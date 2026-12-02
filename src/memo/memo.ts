import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

interface MemoTag { id: string; name: string }
interface MemoEntry {
  id: string;
  tagId: string;
  title: string;
  account: string;
  secret: string;
  url: string;
  note: string;
}
interface MemoBook { version: number; tags: MemoTag[]; entries: MemoEntry[] }
type MemoDraft = Omit<MemoEntry, "id"> & { id?: string };

const emptyBook: MemoBook = { version: 1, tags: [], entries: [] };
const memoWindow = getCurrentWindow();

function escapeHTML(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] ?? char);
}

const icons = {
  copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  edit: '<path d="M12 19h8"/><path d="m16 5 3 3L9 18l-4 1 1-4L16 5Z"/><path d="m14 7 3 3"/>',
} as const;

function iconButton(action: "copy" | "edit", label: string, field = ""): string {
  return `<button class="memo-icon-button" data-action="${action}" ${field ? `data-field="${field}"` : ""} type="button" aria-label="${escapeHTML(label)}" title="${escapeHTML(label)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[action]}</svg></button>`;
}

export function startMemo(root: HTMLElement): void {
  let book: MemoBook = emptyBook;
  let activeTag = "all";
  let selectedId: string | null = null;
  let editing: "new" | "existing" | null = null;
  let addingTag = false;
  let pendingDelete = false;
  let notice = "";
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;
  let loading = true;

  function selected(): MemoEntry | undefined {
    return book.entries.find((entry) => entry.id === selectedId);
  }

  function filtered(): MemoEntry[] {
    return activeTag === "all" ? book.entries : book.entries.filter((entry) => entry.tagId === activeTag);
  }

  function setNotice(message: string): void {
    if (noticeTimer) clearTimeout(noticeTimer);
    notice = message;
    const element = root.querySelector<HTMLElement>(".memo-notice");
    if (element) {
      element.textContent = message;
      element.hidden = !message;
    }
    if (message) noticeTimer = setTimeout(() => {
      notice = "";
      const current = root.querySelector<HTMLElement>(".memo-notice");
      if (current) { current.textContent = ""; current.hidden = true; }
    }, message.includes("失败") ? 6000 : 2500);
  }

  function render(): void {
    const current = selected();
    const entries = filtered();
    const activeName = activeTag === "all" ? "全部备忘" : activeTag === "" ? "未分类" : book.tags.find((tag) => tag.id === activeTag)?.name ?? "备忘录";
    root.innerHTML = `
      <main class="memo-page">
        <nav class="memo-tabs" aria-label="备忘标签">
          <button class="memo-tab ${activeTag === "all" ? "active" : ""}" data-action="tag" data-tag="all">全部</button>
          ${book.entries.some((entry) => !entry.tagId) ? `<button class="memo-tab ${activeTag === "" ? "active" : ""}" data-action="tag" data-tag="">未分类</button>` : ""}
          ${book.tags.map((tag) => `<button class="memo-tab ${activeTag === tag.id ? "active" : ""}" data-action="tag" data-tag="${escapeHTML(tag.id)}">${escapeHTML(tag.name)}</button>`).join("")}
          <button class="memo-tab memo-add-tab" data-action="add-tag">＋ 新标签</button>
        </nav>
        ${addingTag ? `<form id="memo-tag-form" class="memo-tag-form"><input name="name" maxlength="32" required autofocus placeholder="输入标签名称，例如：项目 A" /><button type="submit">添加</button><button type="button" data-action="cancel-tag">取消</button></form>` : ""}
        <div class="memo-notice" role="status" ${notice ? "" : "hidden"}>${escapeHTML(notice)}</div>
        <div class="memo-columns">
          <section class="memo-list-card">
            <div class="memo-card-heading"><div><strong>${escapeHTML(activeName)}</strong><small>${entries.length} 条</small></div><button data-action="new">＋ 新建</button></div>
            <div class="memo-list">
              ${loading ? '<p class="memo-empty">正在读取本机备忘录…</p>' : entries.length ? entries.map((entry) => `
                <button class="memo-list-item ${selectedId === entry.id ? "active" : ""}" data-action="select" data-id="${escapeHTML(entry.id)}">
                  <strong>${escapeHTML(entry.title)}</strong><small>${escapeHTML(entry.account || book.tags.find((tag) => tag.id === entry.tagId)?.name || "备忘事项")}</small>
                </button>`).join("") : '<p class="memo-empty">这里还没有内容，点击“新建”添加。</p>'}
            </div>
          </section>
          <section class="memo-detail-card">
            ${editing ? `
              <form id="memo-entry-form" class="memo-entry-form">
                <div class="memo-card-heading"><strong>${editing === "new" ? "新建备忘" : "编辑备忘"}</strong><button type="button" data-action="cancel-edit">取消</button></div>
                <label>事项名称<input name="title" maxlength="80" required placeholder="例如：项目后台 / GitHub" value="${escapeHTML(editing === "existing" ? current?.title ?? "" : "")}" /></label>
                <label>标签<select name="tagId"><option value="">未分类</option>${book.tags.map((tag) => `<option value="${escapeHTML(tag.id)}" ${(editing === "existing" ? current?.tagId : activeTag) === tag.id ? "selected" : ""}>${escapeHTML(tag.name)}</option>`).join("")}</select></label>
                <label>账号<input name="account" maxlength="256" placeholder="用户名或邮箱，可留空" value="${escapeHTML(editing === "existing" ? current?.account ?? "" : "")}" /></label>
                <label>密码 / Key<textarea name="secret" maxlength="4096" rows="3" placeholder="密码、API Key 或其他凭据">${escapeHTML(editing === "existing" ? current?.secret ?? "" : "")}</textarea></label>
                <label>链接<input name="url" maxlength="512" placeholder="登录地址，可留空" value="${escapeHTML(editing === "existing" ? current?.url ?? "" : "")}" /></label>
                <label>备注<textarea name="note" maxlength="8192" rows="3" placeholder="其他常用信息">${escapeHTML(editing === "existing" ? current?.note ?? "" : "")}</textarea></label>
                <div class="memo-form-actions"><button class="memo-primary" type="submit">保存备忘</button></div>
              </form>` : current ? `
              <div class="memo-card-heading"><strong>${escapeHTML(current.title)}</strong>${iconButton("edit", "编辑备忘")}</div>
              <div class="memo-detail-scroll">
                ${current.account ? `<div class="memo-detail-field"><span>账号</span><div><pre>${escapeHTML(current.account)}</pre>${iconButton("copy", "复制账号", "account")}</div></div>` : ""}
                ${current.secret ? `<div class="memo-detail-field"><span>密码 / Key</span><div><pre>${escapeHTML(current.secret)}</pre>${iconButton("copy", "复制密码或 Key", "secret")}</div></div>` : ""}
                ${current.url ? `<div class="memo-detail-field"><span>链接</span><div><pre>${escapeHTML(current.url)}</pre>${iconButton("copy", "复制链接", "url")}</div></div>` : ""}
                ${current.note ? `<div class="memo-detail-field"><span>备注</span><div><pre>${escapeHTML(current.note)}</pre>${iconButton("copy", "复制备注", "note")}</div></div>` : ""}
                ${!current.account && !current.secret && !current.url && !current.note ? '<p class="memo-empty">这条备忘还没有详细内容。</p>' : ""}
              </div>
              <div class="memo-detail-footer">${pendingDelete ? `<span>确定删除这条备忘？</span><button class="memo-danger" data-action="confirm-delete">确认删除</button><button data-action="cancel-delete">取消</button>` : `<button class="memo-danger" data-action="delete">删除这条备忘</button>`}</div>` : `
              <div class="memo-detail-placeholder"><div class="memo-placeholder-icon">✦</div><strong>选一条备忘查看</strong><p>也可以点击左侧“新建”，按项目标签整理常用信息。</p></div>`}
          </section>
        </div>
      </main>`;
    if (addingTag) root.querySelector<HTMLInputElement>("#memo-tag-form input")?.focus();
  }

  async function refresh(): Promise<void> {
    try { book = await invoke<MemoBook>("memo_load"); notice = ""; }
    catch (error) { notice = `读取失败：${String(error)}`; }
    loading = false;
    render();
  }

  root.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    if (action === "tag") { activeTag = button.dataset.tag ?? "all"; selectedId = null; editing = null; pendingDelete = false; render(); }
    if (action === "add-tag") { addingTag = true; render(); }
    if (action === "cancel-tag") { addingTag = false; render(); }
    if (action === "new") { editing = "new"; selectedId = null; pendingDelete = false; render(); root.querySelector<HTMLInputElement>('input[name="title"]')?.focus(); }
    if (action === "select") { selectedId = button.dataset.id ?? null; editing = null; pendingDelete = false; render(); }
    if (action === "edit") { editing = "existing"; render(); }
    if (action === "cancel-edit") { editing = null; render(); }
    if (action === "delete") { pendingDelete = true; render(); }
    if (action === "cancel-delete") { pendingDelete = false; render(); }
    if (action === "confirm-delete" && selectedId) {
      const id = selectedId;
      void invoke<MemoBook>("memo_delete_entry", { id }).then((updated) => {
        book = updated; selectedId = null; pendingDelete = false; setNotice("已删除备忘"); render();
      }).catch((error) => setNotice(`删除失败：${String(error)}`));
    }
    if (action === "copy" && selected()) {
      const field = button.dataset.field as "account" | "secret" | "url" | "note";
      const value = selected()?.[field] ?? "";
      const fallbackCopy = () => {
        const temporary = document.createElement("textarea");
        temporary.value = value;
        temporary.style.position = "fixed";
        temporary.style.opacity = "0";
        document.body.append(temporary);
        temporary.select();
        const copied = document.execCommand("copy");
        temporary.remove();
        setNotice(copied ? "已复制到剪贴板" : "复制失败，请选中文字后手动复制");
      };
      if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(value).then(() => setNotice("已复制到剪贴板")).catch(fallbackCopy);
      else fallbackCopy();
    }
  });

  root.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submit) submit.disabled = true;
    const data = new FormData(form);
    if (form.id === "memo-tag-form") {
      void invoke<MemoBook>("memo_add_tag", { name: String(data.get("name") ?? "") }).then((updated) => {
        book = updated; activeTag = updated.tags[updated.tags.length - 1]?.id ?? "all"; addingTag = false; setNotice("标签已添加"); render();
      }).catch((error) => { setNotice(`添加标签失败：${String(error)}`); if (submit) submit.disabled = false; });
      return;
    }
    if (form.id !== "memo-entry-form") return;
    const draft: MemoDraft = {
      ...(editing === "existing" && selectedId ? { id: selectedId } : {}),
      tagId: String(data.get("tagId") ?? ""),
      title: String(data.get("title") ?? ""),
      account: String(data.get("account") ?? ""),
      secret: String(data.get("secret") ?? ""),
      url: String(data.get("url") ?? ""),
      note: String(data.get("note") ?? ""),
    };
    void invoke<MemoBook>("memo_save_entry", { draft }).then((updated) => {
      book = updated;
      selectedId = draft.id ?? updated.entries[0]?.id ?? null;
      if (activeTag !== "all" && !updated.entries.some((entry) => entry.id === selectedId && entry.tagId === activeTag)) activeTag = "all";
      editing = null;
      setNotice("已保存到本机");
      render();
    }).catch((error) => { setNotice(`保存失败：${String(error)}`); if (submit) submit.disabled = false; });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && editing) { editing = null; render(); }
  });
  void memoWindow.onCloseRequested((event) => { event.preventDefault(); void memoWindow.hide(); });
  render();
  void refresh();
}
