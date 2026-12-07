(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ZoneWordDrop = factory();
})(globalThis, function () {
  "use strict";
  function shouldCiteWordDrop({ cancelled, pressed, classes }) {
    return !cancelled && !pressed && classes?.includes("OpusApp") && classes.includes("_WwG");
  }

  function prepareWordDrag(event, zotero) {
    const transfer = event.dataTransfer;
    if (event.defaultPrevented || event.shiftKey || !transfer?.types.includes("zotero/item")) return [];
    if (!transfer.types.includes("text/plain")) return [];

    const ids = transfer.getData("zotero/item").split(",").map(Number);
    if (!ids.every(id => Number.isSafeInteger(id) && id > 0)) return [];
    const items = zotero.Items.get(ids);
    if (!items.length || !items.every(item => item?.isRegularItem())) return [];

    const quickCopy = zotero.QuickCopy;
    const format = quickCopy.unserializeSetting(quickCopy.getFormatFromURL(quickCopy.lastActiveURL));
    if (format.mode !== "bibliography") return [];

    transfer.clearData("text/plain");
    transfer.clearData("text/html");
    return ids;
  }

  class WordDrop {
    constructor() { this.native = null; this.attempted = false; }

    initialize() {
      if (this.attempted) return this.native;
      this.attempted = true;
      if (!Zotero.isWin) return null;
      let lib;
      try {
        const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
        lib = ctypes.open("user32.dll");
        const Point = ctypes.StructType("ZoneWordDropPoint", [{x:ctypes.long}, {y:ctypes.long}]);
        const cursor = lib.declare("GetCursorPos", ctypes.winapi_abi, ctypes.int32_t, Point.ptr);
        const windowAt = lib.declare("WindowFromPoint", ctypes.winapi_abi, ctypes.voidptr_t, Point);
        const parent = lib.declare("GetAncestor", ctypes.winapi_abi, ctypes.voidptr_t, ctypes.voidptr_t, ctypes.uint32_t);
        const cls = lib.declare("GetClassNameW", ctypes.winapi_abi, ctypes.int32_t, ctypes.voidptr_t, ctypes.jschar.ptr, ctypes.int32_t);
        const findWindow = lib.declare("FindWindowW", ctypes.winapi_abi, ctypes.voidptr_t, ctypes.jschar.ptr, ctypes.jschar.ptr);
        const foreground = lib.declare("GetForegroundWindow", ctypes.winapi_abi, ctypes.voidptr_t);
        const activate = lib.declare("SetForegroundWindow", ctypes.winapi_abi, ctypes.int32_t, ctypes.voidptr_t);
        const key = lib.declare("GetAsyncKeyState", ctypes.winapi_abi, ctypes.int16_t, ctypes.int32_t);
        this.native = { lib, ctypes, Point, cursor, windowAt, parent, cls, findWindow, foreground, activate, key };
      } catch {
        lib?.close();
      }
      return this.native;
    }

    hasWordWindow() {
      const api = this.initialize();
      return !!api && !api.findWindow("OpusApp", null).isNull();
    }

    canCite(transfer) {
      const api = this.initialize();
      if (!api || !transfer || transfer.mozUserCancelled) return false;
      const point = api.Point();
      if (!api.cursor(point.address())) return false;
      const classes = [];
      let hwnd = api.windowAt(point);
      if (hwnd.isNull()) return false;
      const root = api.parent(hwnd, 2);
      if (root.isNull()) return false;
      for (let i = 0; i < 12 && !hwnd.isNull(); i++) {
        const buffer = api.ctypes.jschar.array(128)();
        if (api.cls(hwnd, buffer, 128)) classes.push(buffer.readString());
        hwnd = api.parent(hwnd, 1);
      }
      if (!shouldCiteWordDrop({ cancelled:!!(api.key(27) & 0x8000), pressed:!!(api.key(1) & 0x8000), classes })) return false;
      const active = () => String(api.foreground()) === String(root);
      if (!active()) api.activate(root);
      return active();
    }

    close() { this.native?.lib.close(); this.native = null; }
  }
  return { WordDrop, shouldCiteWordDrop, prepareWordDrag };
});
