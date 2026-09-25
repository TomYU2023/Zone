export class ZoneAbleSciParent extends JSWindowActorParent {
  async receiveMessage({ name, data }) {
    if (!name.startsWith("Zone:Blob")) return null;
    const browser = this.browsingContext.top.embedderElement;
    const win = browser?.ownerGlobal;
    if (win?.document.documentElement.id !== "zone-ablesci-window"
        || !win.zoneRequestNavigation?.pages.includes(browser)) return { ok: false, message: "求助窗口已关闭。" };
    const { app, itemID } = win.arguments[0];
    try {
      if (name === "Zone:BlobStart") {
        if (this.transfer) throw new Error("上一个文件仍在处理中。");
        this.transfer = await app.startBlobTransfer(itemID, this.manager.documentURI.spec, data.size,
          state => { if (!win.closed) win.zoneSetBlobStatus(state); });
        if (this.destroyed) { await this.transfer.abort(); this.transfer = null; throw new Error("下载页面已关闭。"); }
      } else if (name === "Zone:BlobChunk") {
        if (!this.transfer) throw new Error("文件接收尚未开始。");
        await this.transfer.write(data.chunk);
      } else if (name === "Zone:BlobFinish") {
        if (!this.transfer) throw new Error("文件接收尚未开始。");
        const transfer = this.transfer;
        try { return { ok: true, result: await transfer.finish() }; }
        finally { await transfer.abort(); this.transfer = null; }
      } else if (name === "Zone:BlobAbort") {
        await this.transfer?.abort(); this.transfer = null;
        win.zoneSetBlobStatus({ status: "error", message: data.message || "文件接收中断，请重新下载。" });
      }
      return { ok: true };
    } catch (error) {
      await this.transfer?.abort(); this.transfer = null;
      win.zoneSetBlobStatus({ status: "error", message: error.message });
      return { ok: false, message: error.message };
    }
  }
  didDestroy() {
    this.destroyed = true;
    this.transfer?.abort().catch(() => {});
    this.transfer = null;
  }
}
