import * as React from "react";
import QRCode from "qrcode";

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Prints just a QR label (code, title, subtitle) — nothing else from the
 * page or the dialog it was opened from. */
export async function printQrLabel(url: string, title: string, subtitle?: string) {
  const dataUrl = await QRCode.toDataURL(url, { width: 600, margin: 1 });
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  // No page margin and a blank title: browsers print their header/footer
  // (page title, URL, date) only in the page margin, so this keeps just the label.
  doc.write(`<!doctype html><html><head><title> </title><style>
    @page { margin: 0; }
    body { margin: 0; padding: 12mm; font-family: system-ui, sans-serif; text-align: center; color: #0d0f13; }
    img { width: 60mm; height: 60mm; display: block; margin: 0 auto; }
    .t { margin-top: 3mm; font-size: 14pt; font-weight: 700; }
    .s { margin-top: 1mm; font-size: 10pt; font-family: ui-monospace, monospace; color: #555; }
  </style></head><body>
    <img src="${dataUrl}" alt="QR code" />
    <div class="t">${escapeHtml(title)}</div>
    ${subtitle ? `<div class="s">${escapeHtml(subtitle)}</div>` : ""}
  </body></html>`);
  doc.close();
  const img = doc.querySelector("img")!;
  const go = () => {
    iframe.contentWindow!.focus();
    iframe.contentWindow!.print();
    setTimeout(() => iframe.remove(), 1000);
  };
  if (img.complete) go();
  else img.onload = go;
}

export function QrImage({ url, size = 260 }: { url: string; size?: number }) {
  const [dataUrl, setDataUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(url, { width: size, margin: 1 }).then((result) => {
      if (!cancelled) setDataUrl(result);
    });
    return () => {
      cancelled = true;
    };
  }, [url, size]);

  if (!dataUrl) {
    return (
      <div
        style={{ height: size, width: size }}
        className="mx-auto flex items-center justify-center text-xs text-slate-400 dark:text-slate-500"
      >
        Generating QR...
      </div>
    );
  }
  return (
    <img
      src={dataUrl}
      alt="QR code"
      style={{ height: size, width: size }}
      className="mx-auto"
    />
  );
}
