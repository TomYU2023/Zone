export const BLOB_CHUNK_BYTES = 256 * 1024;
export const BLOB_MAX_BYTES = 100 * 1024 * 1024;

// Object URLs belong to the document that created them. Read them here, before
// the site revokes them, instead of sending their URL to Zotero or the OS.
export function captureBlobDownloads(win, send) {
  const pending = new Map();
  let tail = Promise.resolve();
  const capture = (value, filename = "") => {
    const url = String(value || "");
    if (!url.startsWith("blob:")) return false;
    if (pending.has(url)) return true;
    // Start fetch synchronously: download helpers often revoke immediately
    // after a.click(). Keep failures handled while earlier transfers finish.
    const read = win.fetch(url).then(response => response.blob()).then(blob => ({ blob }), error => ({ error }));
    const task = tail.catch(() => {}).then(async () => {
      try {
        const { blob, error } = await read;
        if (error) throw new Error("网页文件已失效，请在当前网页重新点击下载。");
        if (!blob.size || blob.size > BLOB_MAX_BYTES) throw new Error("文件为空或超过 100 MB，未导入。");
        const query = async (name, data) => {
          const result = await send(name, data);
          if (!result?.ok) throw new Error(result?.message || "文件未能传入 Zotero。");
          return result;
        };
        await query("Zone:BlobStart", { size: blob.size, filename: String(filename).slice(0, 255) });
        for (let offset = 0; offset < blob.size; offset += BLOB_CHUNK_BYTES) {
          const chunk = new Uint8Array(await blob.slice(offset, offset + BLOB_CHUNK_BYTES).arrayBuffer());
          await query("Zone:BlobChunk", { chunk });
        }
        await query("Zone:BlobFinish", {});
      } catch (error) {
        try { await send("Zone:BlobAbort", { message: String(error.message || error).slice(0, 300) }); }
        catch { /* The request window was closed. */ }
      } finally { pending.delete(url); }
    });
    pending.set(url, task);
    tail = task;
    return true;
  };
  const intercept = event => {
    if (event.defaultPrevented || event.button > 0) return;
    const anchor = event.target?.closest?.("a[href]");
    if (anchor && capture(anchor.href, anchor.download)) event.preventDefault();
  };
  win.addEventListener("click", intercept, true);
  // Detached anchors never bubble to window. Cover both a.click() and the
  // dispatchEvent(MouseEvent) pattern used by download helpers such as FileSaver.
  const anchorProto = win.HTMLAnchorElement.prototype;
  for (const [name, native] of [["click", win.HTMLElement.prototype.click], ["dispatchEvent", win.EventTarget.prototype.dispatchEvent]]) {
    Cu.exportFunction(function (...args) {
      const listens = name === "click" || args[0]?.type === "click";
      // FileSaver's plain MouseEvent('click') is non-cancelable. Consume its
      // Blob download before dispatch; preventDefault would still open the OS
      // protocol chooser even though we had already received the file.
      if (name === "dispatchEvent" && args[0]?.type === "click" && !args[0].cancelable
          && capture(this.href, this.download)) return true;
      if (listens) this.addEventListener("click", intercept, true);
      try { return native.apply(this, args); }
      finally { if (listens) this.removeEventListener("click", intercept, true); }
    }, anchorProto, { defineAs: name });
  }
  return capture;
}
