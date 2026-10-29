/**
 * Mastore's photo panel, shown inside the chat by assistants that support MCP Apps (Claude, ChatGPT).
 * The host renders it in a sandboxed frame and passes it the add_photos result; the seller picks or
 * drops photos and the panel sends each one, made JPEG first, to the upload address in that result.
 * Plain HTML and script, no build step: it speaks the MCP Apps messages (ui/initialize and the
 * tool-result notification) itself.
 */

export const PANEL_URI = "ui://mastore/add-photos.html";
export const PANEL_MIME = "text/html;profile=mcp-app";

export function panelHtml(): string {
  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root{--orange:#ff5b32;--orange-100:#fee3d0;--page:#fcf1de;--surface:#fef6e9;--line:#e8e1d3;--line-strong:#d9d1c4;--ink:#1a1a1a;--ink-2:#4b4642;--ink-3:#88847a;--bad:#f50a07}
  *{box-sizing:border-box}
  body{margin:0;font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:transparent}
  .card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:16px}
  h1{font-size:16px;margin:0 0 2px;font-weight:650}
  .sub{color:var(--ink-2);font-size:13px;margin:0 0 12px}
  ul{list-style:none;margin:0 0 12px;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(72px,1fr));gap:8px}
  li{border:1px solid var(--line);border-radius:10px;overflow:hidden;background:#fff;aspect-ratio:1}
  li img{width:100%;height:100%;object-fit:cover;display:block}
  label.drop{display:flex;flex-direction:column;align-items:center;gap:4px;border:1.5px dashed var(--line-strong);border-radius:14px;background:var(--page);padding:18px;text-align:center;cursor:pointer}
  label.drop.over{border-color:var(--orange);background:var(--orange-100)}
  .btn{display:inline-block;margin-top:6px;background:var(--orange);color:#fff;border-radius:999px;padding:7px 16px;font-weight:600;font-size:14px}
  .muted{color:var(--ink-3);font-size:13px}
  .msg{font-size:13px;margin-top:10px;color:var(--ink-2)}
  .err{color:var(--bad)}
  a{color:var(--ink-2)}
  input[type=file]{position:absolute;width:1px;height:1px;opacity:0}
</style></head>
<body>
<div class="card" id="root"><p class="muted">Loading…</p></div>
<script>
(function(){
  var data = null, busy = 0, added = 0, error = "", nextId = 1, pending = {};
  var root = document.getElementById("root");

  function send(m){ window.parent.postMessage(m, "*"); }
  function request(method, params){
    var id = nextId++;
    send({ jsonrpc: "2.0", id: id, method: method, params: params || {} });
    return new Promise(function(resolve){ pending[id] = resolve; setTimeout(function(){ if (pending[id]) { delete pending[id]; resolve(null); } }, 10000); });
  }
  function notify(method, params){ send({ jsonrpc: "2.0", method: method, params: params || {} }); }

  function esc(s){ return String(s).replace(/[&<>"']/g, function(c){ return ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]; }); }

  function resize(){ notify("ui/notifications/size-changed", { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight }); }

  function render(){
    if (!data || !data.upload_api) { root.innerHTML = '<p class="muted">Nothing to add photos to.</p>'; resize(); return; }
    var photos = (data.photos || []).map(function(u, i){ return '<li><img src="' + esc(u) + '" alt="' + (i ? "Photo " + (i + 1) : "Main photo") + '"></li>'; }).join("");
    root.innerHTML =
      '<h1>Add photos to ' + esc(data.title || "this product") + '</h1>' +
      '<p class="sub">They go on every marketplace it\\'s listed on. The first photo is the main one.</p>' +
      (photos ? '<ul>' + photos + '</ul>' : '') +
      '<label class="drop" id="drop"><input type="file" id="file" accept="image/*" multiple>' +
      '<strong>' + (busy ? "Adding " + busy + "…" : "Choose photos") + '</strong>' +
      '<span class="muted">or drag them here</span><span class="btn">Upload</span></label>' +
      (added && !busy ? '<p class="msg">Added ' + added + ' photo' + (added === 1 ? '' : 's') + '. Carry on in the chat.</p>' : '') +
      (error ? '<p class="msg err">' + esc(error) + '</p>' : '') +
      (data.upload_page ? '<p class="msg muted">Not working here? <a href="' + esc(data.upload_page) + '" id="open">Open the upload page</a> (works on your phone too).</p>' : '');
    var input = document.getElementById("file"), drop = document.getElementById("drop"), open = document.getElementById("open");
    input.addEventListener("change", function(){ add(input.files); });
    drop.addEventListener("dragover", function(e){ e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", function(){ drop.classList.remove("over"); });
    drop.addEventListener("drop", function(e){ e.preventDefault(); drop.classList.remove("over"); add(e.dataTransfer.files); });
    if (open) open.addEventListener("click", function(e){ e.preventDefault(); request("ui/open-link", { url: data.upload_page }).then(function(r){ if (!r) window.open(data.upload_page, "_blank"); }); });
    resize();
  }

  // Shrink to JPEG in the panel. createImageBitmap needs no image URL, which ChatGPT's frame blocks
  // for blob: addresses. If the browser can't, the original goes up as it is (Mastore shrinks it),
  // provided it fits in one upload.
  function toJpeg(file){
    if (!window.createImageBitmap) return asIs(file);
    return createImageBitmap(file).then(function(bmp){
      var scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
      var c = document.createElement("canvas");
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      var ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
      if (bmp.close) bmp.close();
      return new Promise(function(resolve){ c.toBlob(function(b){ resolve(b || file); }, "image/jpeg", 0.86); });
    }).catch(function(){ return asIs(file); });
  }
  function asIs(file){
    if (file.size > 4000000) return Promise.reject(new Error(file.name + " is too large to send from here. Use the upload page below."));
    return Promise.resolve(file);
  }

  function add(files){
    if (!files || !files.length) return;
    error = ""; var list = Array.prototype.slice.call(files); busy += list.length; render();
    var chain = Promise.resolve();
    list.forEach(function(file){
      chain = chain.then(function(){
        return toJpeg(file).then(function(blob){
          var body = new FormData(); body.append("photo", blob, "photo.jpg");
          return fetch(data.upload_api, { method: "POST", body: body });
        }).then(function(res){ return res.json().then(function(j){ if (!res.ok || !j.photos) throw new Error(j.message || "Could not add " + file.name + "."); return j; }); })
          .then(function(j){ data.photos = j.photos; added++; })
          .catch(function(e){ error = (e && e.message && e.message !== "Failed to fetch") ? e.message : "Could not send " + file.name + " to Mastore. Try the upload page below."; })
          .then(function(){ busy--; render(); });
      });
    });
    chain.then(function(){
      if (added) notify("ui/update-model-context", { content: [{ type: "text", text: "The seller added " + added + " photo(s) to " + (data.title || "the product") + " in Mastore's photo panel. It now has " + data.photos.length + " photo(s)." }] });
    });
  }

  window.addEventListener("message", function(e){
    if (e.source !== window.parent) return;
    var m = e.data; if (!m || m.jsonrpc !== "2.0") return;
    if (m.id != null && pending[m.id] && !m.method) { var r = pending[m.id]; delete pending[m.id]; r(m.result || null); return; }
    if (m.method === "ui/notifications/tool-result" && m.params) { data = m.params.structuredContent || data; render(); }
    if (m.method === "ui/resource-teardown" && m.id != null) send({ jsonrpc: "2.0", id: m.id, result: {} });
  });

  request("ui/initialize", { protocolVersion: "2026-01-26", appCapabilities: {}, appInfo: { name: "mastore-photo-panel", version: "1.0.0" }, clientInfo: { name: "mastore-photo-panel", version: "1.0.0" } })
    .then(function(){ notify("ui/notifications/initialized"); });

  // ChatGPT also hands the result over directly.
  if (window.openai && window.openai.toolOutput) { data = window.openai.toolOutput; render(); }
  if (window.ResizeObserver) new ResizeObserver(resize).observe(document.body);
})();
</script>
</body></html>`;
}
