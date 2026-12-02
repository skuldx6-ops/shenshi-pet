use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State, WebviewWindow};

pub struct MemoLock(pub Mutex<()>);

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoTag {
    id: String,
    name: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoEntry {
    id: String,
    tag_id: String,
    title: String,
    account: String,
    secret: String,
    url: String,
    note: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoBook {
    version: u8,
    tags: Vec<MemoTag>,
    entries: Vec<MemoEntry>,
}

impl Default for MemoBook {
    fn default() -> Self {
        Self { version: 1, tags: Vec::new(), entries: Vec::new() }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoDraft {
    id: Option<String>,
    tag_id: String,
    title: String,
    account: String,
    secret: String,
    url: String,
    note: String,
}

fn check_window(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "memo" { Ok(()) } else { Err("只能从备忘录窗口访问本机备忘内容".into()) }
}

fn memo_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|dir| dir.join("memo.json")).map_err(|e| e.to_string())
}

fn load_book(app: &AppHandle) -> Result<MemoBook, String> {
    let path = memo_path(app)?;
    let backup = path.with_extension("json.bak");
    if !path.exists() && backup.exists() {
        fs::rename(&backup, &path).map_err(|e| format!("恢复备忘录失败：{e}"))?;
    }
    if !path.exists() { return Ok(MemoBook::default()); }
    let bytes = fs::read(path).map_err(|e| format!("读取备忘录失败：{e}"))?;
    let book: MemoBook = serde_json::from_slice(&bytes).map_err(|e| format!("备忘录文件格式错误：{e}"))?;
    if book.version != 1 { return Err("备忘录文件版本不受支持".into()); }
    Ok(book)
}

fn save_book(app: &AppHandle, book: &MemoBook) -> Result<(), String> {
    let path = memo_path(app)?;
    let dir = path.parent().ok_or("无法确定备忘录目录")?;
    fs::create_dir_all(dir).map_err(|e| format!("创建备忘录目录失败：{e}"))?;
    let temporary = path.with_extension("json.tmp");
    let backup = path.with_extension("json.bak");
    let bytes = serde_json::to_vec_pretty(book).map_err(|e| e.to_string())?;
    if temporary.exists() { fs::remove_file(&temporary).map_err(|e| e.to_string())?; }
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    if path.exists() {
        if backup.exists() { fs::remove_file(&backup).map_err(|e| e.to_string())?; }
        fs::rename(&path, &backup).map_err(|e| e.to_string())?;
    }
    if let Err(error) = fs::rename(&temporary, &path) {
        if backup.exists() { let _ = fs::rename(&backup, &path); }
        return Err(format!("保存备忘录失败：{error}"));
    }
    if backup.exists() { let _ = fs::remove_file(backup); }
    Ok(())
}

fn check_length(value: &str, label: &str, maximum: usize) -> Result<(), String> {
    if value.chars().count() > maximum { Err(format!("{label}不能超过 {maximum} 个字符")) } else { Ok(()) }
}

#[tauri::command]
pub fn memo_load(window: WebviewWindow, app: AppHandle, state: State<'_, MemoLock>) -> Result<MemoBook, String> {
    check_window(&window)?;
    let _guard = state.0.lock().map_err(|_| "备忘录暂时不可用")?;
    load_book(&app)
}

#[tauri::command]
pub fn memo_add_tag(window: WebviewWindow, app: AppHandle, state: State<'_, MemoLock>, name: String) -> Result<MemoBook, String> {
    check_window(&window)?;
    let name = name.trim().to_string();
    if name.is_empty() { return Err("请输入标签名称".into()); }
    check_length(&name, "标签名称", 32)?;
    let _guard = state.0.lock().map_err(|_| "备忘录暂时不可用")?;
    let mut book = load_book(&app)?;
    if book.tags.len() >= 50 { return Err("最多添加 50 个标签".into()); }
    if book.tags.iter().any(|tag| tag.name.eq_ignore_ascii_case(&name)) { return Err("这个标签已经存在".into()); }
    book.tags.push(MemoTag { id: uuid::Uuid::new_v4().to_string(), name });
    save_book(&app, &book)?;
    Ok(book)
}

#[tauri::command]
pub fn memo_save_entry(window: WebviewWindow, app: AppHandle, state: State<'_, MemoLock>, draft: MemoDraft) -> Result<MemoBook, String> {
    check_window(&window)?;
    let title = draft.title.trim().to_string();
    if title.is_empty() { return Err("请输入事项名称".into()); }
    check_length(&title, "事项名称", 80)?;
    check_length(&draft.account, "账号", 256)?;
    check_length(&draft.secret, "密码或 Key", 4096)?;
    check_length(&draft.url, "链接", 512)?;
    check_length(&draft.note, "备注", 8192)?;
    let _guard = state.0.lock().map_err(|_| "备忘录暂时不可用")?;
    let mut book = load_book(&app)?;
    if !draft.tag_id.is_empty() && !book.tags.iter().any(|tag| tag.id == draft.tag_id) {
        return Err("所选标签不存在".into());
    }
    let id = draft.id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    if !book.entries.iter().any(|entry| entry.id == id) && book.entries.len() >= 500 {
        return Err("最多保存 500 条备忘".into());
    }
    let entry = MemoEntry {
        id: id.clone(), tag_id: draft.tag_id, title, account: draft.account,
        secret: draft.secret, url: draft.url, note: draft.note,
    };
    if let Some(index) = book.entries.iter().position(|existing| existing.id == id) {
        book.entries[index] = entry;
    } else {
        book.entries.insert(0, entry);
    }
    save_book(&app, &book)?;
    Ok(book)
}

#[tauri::command]
pub fn memo_delete_entry(window: WebviewWindow, app: AppHandle, state: State<'_, MemoLock>, id: String) -> Result<MemoBook, String> {
    check_window(&window)?;
    let _guard = state.0.lock().map_err(|_| "备忘录暂时不可用")?;
    let mut book = load_book(&app)?;
    let before = book.entries.len();
    book.entries.retain(|entry| entry.id != id);
    if book.entries.len() == before { return Err("这条备忘已不存在".into()); }
    save_book(&app, &book)?;
    Ok(book)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memo_book_round_trip_includes_plain_text_fields() {
        let book = MemoBook { version: 1, tags: vec![MemoTag { id: "t1".into(), name: "项目".into() }],
            entries: vec![MemoEntry { id: "e1".into(), tag_id: "t1".into(), title: "服务".into(),
                account: "user".into(), secret: "example-key".into(), url: "".into(), note: "本机备忘".into() }] };
        let bytes = serde_json::to_vec(&book).unwrap();
        let restored: MemoBook = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(restored.entries[0].secret, "example-key");
    }
}
