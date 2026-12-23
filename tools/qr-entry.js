// Bundled into js/vendor/qr.js with `npm run vendor`.
import qrcode from 'qrcode-generator';
/** 回傳 SVG 字串。 */
export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}
