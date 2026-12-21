// graphic-layout.js —— 「图文成品」版式模板（主图 / 详情长图 / 海报）
// 只负责把产品底图 + 文案字段渲染成一张固定尺寸的 HTML（离屏窗口截图导出 PNG，文字全部代码排版、不让模型写字）。
// 模板清单：GRAPHIC_TEMPLATES；buildGraphicHtml(id, graphic, imageDataUrl, extra) → { width, height, html }
// 注意：页面里图片必须以 data URL 内联（不用任何外链资源 / 网络字体），才能离线稳定出图。
// 版式统一用 flex 纵向布局：文字多 / 少都靠中间的产品图区伸缩，不叠字、不裁掉卖点或底栏。

export const GRAPHIC_TEMPLATES = [
  { id: 'main-clean', name: '主图 · 白底纯净版', w: 1000, h: 1000, usesText: false, hint: '平台白底图：只放产品，不放文字（1:1，1000×1000）' },
  { id: 'main-sell', name: '主图 · 卖点版', w: 1000, h: 1000, usesText: true, hint: '主标题 + 副标题 + 卖点条 + 价格 + 角标（1:1，1000×1000）' },
  { id: 'detail-long', name: '详情长图 · 750 宽', w: 750, h: 2400, usesText: true, hint: '头图 + 核心卖点 + 产品信息 + 底部（宽 750，按屏切图）' },
  { id: 'poster-promo', name: '促销海报 · 1080×1440', w: 1080, h: 1440, usesText: true, hint: '大字促销 + 价格 + 产品 + 活动信息（3:4）' },
  { id: 'poster-open', name: '开业海报 · 1080×1440', w: 1080, h: 1440, usesText: true, hint: '开业主题 + 活动利益点 + 产品 + 时间地址（3:4）' },
];

export function graphicTemplate(id) {
  return GRAPHIC_TEMPLATES.find(t => t.id === id) || GRAPHIC_TEMPLATES[1];
}

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function splitBullets(text) {
  return String(text || '')
    .split(/[\r\n]+|；|;/)
    .map(x => x.replace(/^(?:[-•·]\s*|\d{1,2}[.、)）]\s*)/, '').trim())
    .filter(Boolean)
    .slice(0, 4);
}

const FONT = `'Microsoft YaHei','PingFang SC','Noto Sans SC','Heiti SC',sans-serif`;
const SERIF = `'Source Han Serif SC','Songti SC','STSong','SimSun',serif`;

function baseCss(w, h) {
  return `
  *{box-sizing:border-box;margin:0;padding:0}
  html{width:${w}px;min-height:${h}px;overflow-x:hidden;background:#fff}
  html::-webkit-scrollbar,body::-webkit-scrollbar{width:0;height:0;display:none}
  body{width:${w}px;height:${h}px;overflow:hidden;background:#fff;font-family:${FONT};-webkit-font-smoothing:antialiased;text-rendering:geometricPrecision}
  .canvas{position:relative;width:${w}px;height:${h}px;overflow:hidden}
  .img{display:block;width:100%;height:100%;object-fit:cover}
  .img.contain{object-fit:contain}
  .ph{width:100%;height:100%;display:flex;align-items:center;justify-content:center;border:3px dashed rgba(0,0,0,.18);border-radius:28px;color:rgba(0,0,0,.35);font-size:30px;letter-spacing:2px;background:rgba(0,0,0,.03)}
  .clamp2{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;text-wrap:balance}
  .clamp4{display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
  .ell{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .fitbox{position:relative;overflow:hidden}
  .fitbox>.img,.fitbox>.ph{position:absolute;inset:0;width:100%;height:100%}
  `;
}

function pic(imageDataUrl, cls = 'img', phLabel = '产品底图未选') {
  if (imageDataUrl && /^data:image\//i.test(imageDataUrl)) {
    return `<img class="${cls}" src="${imageDataUrl}" alt="" />`;
  }
  return `<div class="ph">${esc(phLabel)}</div>`;
}

/* ------------------------------ 主图 · 白底纯净版 ------------------------------ */
function tplMainClean(g, img) {
  return `<div class="canvas" style="background:#ffffff;display:flex;align-items:center;justify-content:center">
  <div style="position:absolute;left:120px;right:120px;bottom:118px;height:60px;border-radius:50%;background:radial-gradient(closest-side, rgba(40,30,20,.20), rgba(40,30,20,0));filter:blur(6px)"></div>
  <div style="position:relative;width:800px;height:800px;margin-top:-20px">${pic(img, 'img contain', '产品白底图 · 未选底图')}</div>
</div>`;
}

/* ------------------------------ 主图 · 卖点版 ------------------------------ */
function tplMainSell(g, img) {
  const bullets = splitBullets(g.bullets);
  const has = (s) => String(s || '').trim();
  const priceLen = String(g.price || '').length;
  return `<div class="canvas" style="background:linear-gradient(158deg,#FBF6EC 0%,#F3E8D6 52%,#EADCC3 100%);color:#221C15;display:flex;flex-direction:column;padding:46px 52px 42px">
  <div style="position:absolute;inset:0;background:radial-gradient(720px 520px at 88% 18%, rgba(255,255,255,.85), rgba(255,255,255,0) 70%)"></div>

  <div style="position:relative;flex:none;display:flex;justify-content:space-between;align-items:center;gap:20px;min-height:56px">
    ${has(g.brand) ? `<span class="ell" style="display:inline-block;padding:10px 24px;border-radius:999px;background:#221C15;color:#FBF6EC;font-size:26px;font-weight:700;letter-spacing:3px;max-width:560px">${esc(g.brand)}</span>` : '<span></span>'}
    ${has(g.promo) ? `<span class="ell" style="flex:none;max-width:340px;padding:12px 28px;border-radius:999px;background:#C2452D;color:#fff;font-size:28px;font-weight:800;letter-spacing:2px;box-shadow:0 10px 24px rgba(194,69,45,.28)">${esc(g.promo)}</span>` : ''}
  </div>

  ${has(g.title) ? `<div class="clamp2" style="position:relative;flex:none;margin-top:28px;font-size:80px;line-height:1.07;font-weight:900;letter-spacing:1px;color:#1F1912">${esc(g.title)}</div>` : ''}
  ${has(g.subtitle) ? `<div style="position:relative;flex:none;display:flex;align-items:center;gap:16px;margin-top:16px">
    <span style="width:48px;height:8px;border-radius:8px;background:#C2452D;flex:none"></span>
    <div class="ell" style="font-size:31px;font-weight:600;color:#5A4C3B;letter-spacing:1px">${esc(g.subtitle)}</div>
  </div>` : ''}

  <div class="fitbox" style="flex:1;min-height:260px;margin-top:22px;border-radius:42px;background:#E7DAC3;box-shadow:0 26px 52px rgba(70,48,20,.18)">
    ${pic(img, 'img contain')}
    <div style="position:absolute;inset:0;border-radius:42px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35);pointer-events:none"></div>
    ${has(g.price) ? `<div style="position:absolute;right:20px;bottom:20px;max-width:72%;padding:16px 30px 18px;border-radius:26px;background:#221C15;color:#FBF6EC;box-shadow:0 16px 34px rgba(20,14,8,.30);text-align:right">
      <div class="ell" style="font-size:${priceLen > 8 ? 46 : 62}px;font-weight:900;line-height:1.02;letter-spacing:1px;color:#F6C56B">${esc(g.price)}</div>
    </div>` : ''}
  </div>

  ${bullets.length ? `<div style="position:relative;flex:none;display:flex;flex-wrap:wrap;gap:12px;margin-top:18px">
    ${bullets.map(b => `<div class="ell" style="flex:1 1 calc(50% - 6px);min-width:0;padding:15px 20px;border-radius:20px;background:rgba(255,252,246,.86);border:2px solid rgba(34,28,21,.10);font-size:26px;font-weight:700;color:#3B3024;text-align:center">${esc(b)}</div>`).join('')}
  </div>` : (has(g.footer) ? `<div class="ell" style="position:relative;flex:none;margin-top:16px;font-size:24px;color:#6B5B47;letter-spacing:1px">${esc(g.footer)}</div>` : '')}
</div>`;
}

/* ------------------------------ 详情长图 ------------------------------ */
function tplDetailLong(g, img, extra = {}) {
  const bullets = splitBullets(g.bullets);
  const has = (s) => String(s || '').trim();
  const desc = String(extra.selling || '').trim();
  const nums = ['01', '02', '03', '04'];
  return `<div class="canvas" style="background:#F5EEE2;color:#231C14;display:flex;flex-direction:column">
  <!-- 顶部品牌条 -->
  <div style="flex:none;height:96px;padding:0 44px;display:flex;align-items:center;justify-content:space-between;gap:20px;background:#221C15;color:#F7EFE0">
    <span class="ell" style="font-size:30px;font-weight:800;letter-spacing:6px;max-width:500px">${esc(g.brand || g.title || 'PRODUCT')}</span>
    ${has(g.promo) ? `<span class="ell" style="flex:none;max-width:220px;padding:8px 22px;border-radius:999px;background:#C2452D;font-size:24px;font-weight:700;letter-spacing:2px">${esc(g.promo)}</span>` : `<span style="flex:none;font-size:23px;letter-spacing:3px;opacity:.6">DETAILS</span>`}
  </div>

  <!-- 标题 + 副标题 -->
  <div style="flex:none;padding:38px 44px 0">
    ${has(g.title) ? `<div class="clamp2" style="font-size:60px;line-height:1.12;font-weight:900;letter-spacing:1px">${esc(g.title)}</div>` : ''}
    ${has(g.subtitle) ? `<div style="margin-top:14px;display:flex;align-items:center;gap:14px"><span style="width:44px;height:7px;border-radius:8px;background:#C2452D;flex:none"></span><span class="ell" style="font-size:28px;font-weight:600;color:#5C4C39">${esc(g.subtitle)}</span></div>` : ''}
  </div>

  <!-- 头图（占剩余高度） -->
  <div class="fitbox" style="flex:1;min-height:280px;margin:26px 44px 0;border-radius:36px;background:#E9DCC5;box-shadow:0 22px 44px rgba(70,48,20,.16)">
    ${pic(img, 'img contain')}
  </div>

  ${has(g.price) ? `<div style="flex:none;margin:24px 44px 0;display:flex;align-items:center;justify-content:space-between;gap:20px;padding:24px 32px;border-radius:26px;background:#221C15;color:#F7EFE0">
    <span style="flex:none;font-size:26px;letter-spacing:2px;opacity:.82">到手价 / 活动价</span>
    <span class="ell" style="font-size:${String(g.price).length > 8 ? 46 : 56}px;font-weight:900;color:#F6C56B;max-width:520px">${esc(g.price)}</span>
  </div>` : ''}

  <!-- 核心卖点 -->
  ${bullets.length ? `<div style="flex:none;padding:34px 44px 0">
    <div style="display:flex;align-items:baseline;gap:16px;margin-bottom:20px">
      <span style="font-size:42px;font-weight:900;letter-spacing:2px">核心卖点</span>
      <span style="font-size:22px;letter-spacing:5px;color:#A08B70">HIGHLIGHTS</span>
    </div>
    <div style="display:flex;flex-direction:column;gap:14px">
      ${bullets.map((b, i) => `<div style="display:flex;align-items:center;gap:22px;padding:22px 28px;border-radius:24px;background:#FFFDF8;border:2px solid rgba(34,28,21,.08)">
        <span style="font-size:30px;font-weight:900;color:#C2452D;font-family:Georgia,'Times New Roman',serif;width:52px;flex:none">${nums[i]}</span>
        <span class="ell" style="font-size:31px;font-weight:700;color:#2A2219">${esc(b)}</span>
      </div>`).join('')}
    </div>
  </div>` : ''}

  <!-- 产品信息（长文最多 4 行，超出省略） -->
  ${desc ? `<div style="flex:none;padding:30px 44px 0">
    <div style="font-size:34px;font-weight:900;letter-spacing:2px;margin-bottom:16px">产品信息</div>
    <div class="clamp4" style="padding:26px 30px;border-radius:26px;background:#EFE4D0;font-size:26px;line-height:1.66;color:#4A3D2D;white-space:pre-wrap">${esc(desc)}</div>
  </div>` : ''}

  <!-- 底部 -->
  <div style="flex:none;margin-top:32px;padding:30px 44px 36px;background:#221C15;color:#F7EFE0">
    ${has(g.footer) ? `<div style="font-size:25px;line-height:1.6;color:#D9CCB6;white-space:pre-wrap">${esc(g.footer)}</div>` : `<div class="ell" style="font-size:25px;color:#D9CCB6">${esc(g.brand || '')}${has(g.brand) ? ' · ' : ''}${esc(g.title || '产品详情')}</div>`}
    <div style="margin-top:18px;height:2px;background:rgba(247,239,224,.18)"></div>
    <div style="display:flex;justify-content:space-between;gap:20px;margin-top:16px;font-size:21px;letter-spacing:3px;color:rgba(247,239,224,.5)"><span style="flex:none">PRODUCT DETAIL</span><span class="ell">${esc(g.brand || '')}</span></div>
  </div>
</div>`;
}

/* ------------------------------ 促销海报 ------------------------------ */
function tplPosterPromo(g, img) {
  const bullets = splitBullets(g.bullets);
  const has = (s) => String(s || '').trim();
  const priceLen = String(g.price || '').length;
  return `<div class="canvas" style="background:#1C1611;color:#F8F0E2;display:flex;flex-direction:column;padding:58px 72px 46px">
  <div style="position:absolute;inset:0;background:
    radial-gradient(760px 620px at 82% 16%, rgba(214,120,54,.55), rgba(214,120,54,0) 70%),
    radial-gradient(620px 560px at 8% 92%, rgba(150,64,38,.5), rgba(150,64,38,0) 72%),
    linear-gradient(160deg,#221913 0%,#17110D 100%)"></div>
  <div style="position:absolute;inset:26px;border:2px solid rgba(246,197,107,.35);border-radius:34px;pointer-events:none"></div>

  <div style="position:relative;flex:none;display:flex;justify-content:space-between;align-items:center;gap:20px;min-height:60px">
    <span class="ell" style="flex:1;font-size:28px;font-weight:700;letter-spacing:6px;color:rgba(248,240,226,.86)">${esc(g.brand || '')}</span>
    ${has(g.promo) ? `<span class="ell" style="flex:none;max-width:440px;padding:14px 32px;border-radius:999px;background:#F6C56B;color:#221913;font-size:30px;font-weight:900;letter-spacing:3px;box-shadow:0 14px 30px rgba(0,0,0,.35)">${esc(g.promo)}</span>` : ''}
  </div>

  <div style="position:relative;flex:none;margin-top:30px">
    ${has(g.title) ? `<div class="clamp2" style="font-size:${has(g.title).length > 11 ? 88 : (has(g.title).length > 8 ? 100 : 118)}px;line-height:1.06;font-weight:900;letter-spacing:2px;color:#FBF3E4;text-shadow:0 16px 46px rgba(0,0,0,.45)">${esc(g.title)}</div>` : ''}
    ${has(g.subtitle) ? `<div class="ell" style="margin-top:16px;font-size:36px;font-weight:600;letter-spacing:3px;color:#F6C56B">${esc(g.subtitle)}</div>` : ''}
  </div>

  <div class="fitbox" style="flex:1;min-height:240px;margin-top:24px;border-radius:50% 50% 40px 40px;background:#30241A;box-shadow:0 34px 76px rgba(0,0,0,.5), inset 0 0 0 3px rgba(246,197,107,.30)">
    ${pic(img, 'img contain')}
  </div>

  ${has(g.price) ? `<div style="position:relative;flex:none;align-self:flex-start;margin-top:20px;transform:rotate(-2deg);padding:18px 38px 22px;border-radius:26px;background:#C2452D;color:#fff;box-shadow:0 20px 42px rgba(0,0,0,.42);max-width:720px">
    <div class="ell" style="font-size:${priceLen > 8 ? 56 : 82}px;font-weight:900;line-height:1.04;letter-spacing:1px">${esc(g.price)}</div>
  </div>` : ''}

  ${bullets.length ? `<div style="position:relative;flex:none;display:flex;flex-wrap:wrap;gap:12px;margin-top:18px">
    ${bullets.map(b => `<span class="ell" style="flex:1 1 calc(50% - 6px);min-width:0;padding:13px 24px;border-radius:999px;background:rgba(248,240,226,.12);border:2px solid rgba(246,197,107,.35);font-size:26px;font-weight:700;color:#F6E7CB;text-align:center">${esc(b)}</span>`).join('')}
  </div>` : ''}

  ${has(g.footer) ? `<div class="ell" style="position:relative;flex:none;margin-top:16px;font-size:25px;letter-spacing:2px;color:rgba(248,240,226,.72)">${esc(g.footer)}</div>` : ''}
</div>`;
}

/* ------------------------------ 开业海报 ------------------------------ */
function tplPosterOpen(g, img) {
  const bullets = splitBullets(g.bullets);
  const has = (s) => String(s || '').trim();
  const priceLen = String(g.price || '').length;
  return `<div class="canvas" style="background:linear-gradient(172deg,#FBF4E6 0%,#F2E3CB 58%,#E9D3B2 100%);color:#231A11;display:flex;flex-direction:column">
  <div style="position:absolute;right:-160px;top:-160px;width:620px;height:620px;border-radius:50%;background:radial-gradient(closest-side, rgba(214,96,54,.28), rgba(214,96,54,0));pointer-events:none"></div>
  <div style="position:absolute;left:-180px;bottom:-140px;width:560px;height:560px;border-radius:50%;background:radial-gradient(closest-side, rgba(214,158,70,.30), rgba(214,158,70,0));pointer-events:none"></div>

  <div style="position:relative;flex:none;height:108px;padding:0 72px;background:#B23A24;display:flex;align-items:center;justify-content:center;gap:20px;color:#FFF4E2">
    <span style="width:44px;height:2px;background:rgba(255,244,226,.7);flex:none"></span>
    <span class="ell" style="font-size:32px;font-weight:800;letter-spacing:10px">${esc(g.brand || '新店开业')}</span>
    <span style="width:44px;height:2px;background:rgba(255,244,226,.7);flex:none"></span>
  </div>

  <div style="position:relative;flex:1;min-height:0;display:flex;flex-direction:column;padding:30px 72px 26px">
    ${has(g.title) ? `<div class="clamp2" style="flex:none;text-align:center;font-family:${SERIF};font-size:${has(g.title).length > 12 ? 76 : (has(g.title).length > 9 ? 86 : 112)}px;line-height:1.08;font-weight:900;letter-spacing:5px;color:#2A1C10">${esc(g.title)}</div>` : ''}
    ${has(g.subtitle) ? `<div class="ell" style="flex:none;margin-top:12px;text-align:center;font-size:32px;font-weight:700;letter-spacing:4px;color:#8F3A22">${esc(g.subtitle)}</div>` : ''}

    <div style="position:relative;flex:1;min-height:200px;margin-top:20px;display:flex;justify-content:center">
      <div class="fitbox" style="width:58%;height:100%;border-radius:270px 270px 34px 34px;background:#EADBC2;border:9px solid #FFF9EE;box-shadow:0 30px 58px rgba(90,56,24,.24)">
        ${pic(img, 'img contain')}
      </div>
      ${has(g.promo) ? `<div style="position:absolute;left:0;top:52%;transform:rotate(-6deg);padding:16px 28px;border-radius:18px;background:#B23A24;color:#FFF4E2;box-shadow:0 18px 36px rgba(120,40,20,.35);max-width:240px;text-align:center">
        <div class="clamp2" style="font-size:32px;font-weight:900;line-height:1.2;letter-spacing:2px">${esc(g.promo)}</div>
      </div>` : ''}
      ${has(g.price) ? `<div style="position:absolute;right:0;top:36%;transform:rotate(4deg);padding:18px 30px 20px;border-radius:20px;background:#231A11;color:#F6C56B;box-shadow:0 20px 40px rgba(30,18,8,.35);max-width:330px;text-align:center">
        <div class="ell" style="font-size:${priceLen > 9 ? 32 : (priceLen > 6 ? 38 : 46)}px;font-weight:900;line-height:1.14">${esc(g.price)}</div>
      </div>` : ''}
    </div>

    ${bullets.length ? `<div style="flex:none;display:flex;flex-wrap:wrap;gap:12px;margin-top:20px">
      ${bullets.map(b => `<div style="flex:1 1 calc(50% - 6px);min-width:0;display:flex;align-items:center;gap:14px;padding:16px 22px;border-radius:18px;background:rgba(255,250,240,.82);border:2px solid rgba(140,86,38,.16)">
        <span style="width:12px;height:12px;border-radius:50%;background:#B23A24;flex:none"></span>
        <span class="ell" style="font-size:28px;font-weight:700;color:#3B2A1A">${esc(b)}</span>
      </div>`).join('')}
    </div>` : ''}
  </div>

  <div style="position:relative;flex:none;padding:24px 72px 28px;background:#231A11;color:#F5E8D2;display:flex;align-items:center;gap:24px">
    <div class="ell" style="flex:1;font-size:25px;font-weight:600;letter-spacing:2px">${esc(g.footer || g.brand || '')}</div>
    <div style="flex:none;font-size:21px;letter-spacing:4px;opacity:.55">GRAND OPENING</div>
  </div>
</div>`;
}

/** 生成成品的完整 HTML（带内联 CSS）；id 不合法时回退到主图卖点版 */
export function buildGraphicHtml(id, g, imageDataUrl, extra = {}) {
  const tpl = graphicTemplate(id);
  const cfg = Object.assign({}, g || {});
  let inner = '';
  if (tpl.id === 'main-clean') inner = tplMainClean(cfg, imageDataUrl);
  else if (tpl.id === 'detail-long') inner = tplDetailLong(cfg, imageDataUrl, extra);
  else if (tpl.id === 'poster-promo') inner = tplPosterPromo(cfg, imageDataUrl);
  else if (tpl.id === 'poster-open') inner = tplPosterOpen(cfg, imageDataUrl);
  else inner = tplMainSell(cfg, imageDataUrl);
  const html = `<!doctype html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=${tpl.w}, initial-scale=1" /><style>${baseCss(tpl.w, tpl.h)}</style></head><body>${inner}</body></html>`;
  return { width: tpl.w, height: tpl.h, html, name: tpl.name, id: tpl.id };
}
