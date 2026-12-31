import type { WorkflowBeat, WorkflowStyle } from './workflowTypes';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const FONT_FACE = `
      @font-face {
        font-family: "NotoSC";
        src: url("assets/fonts/NotoSansSC-Variable.ttf") format("truetype");
        font-weight: 100 900;
      }`;

function themeCss(style: WorkflowStyle): { bg: string; card: string; fg: string; accent: string; border: string; shadow: string } {
  if (style === 'A') {
    return {
      bg: '#ffe24a',
      card: '#fffdf5',
      fg: '#161823',
      accent: '#fe2c55',
      border: '8px solid #161823',
      shadow: '0 18px 0 rgba(22,24,35,0.9)',
    };
  }
  if (style === 'B') {
    return {
      bg: '#1f3b32',
      card: 'rgba(255,249,236,0.08)',
      fg: '#fff9ec',
      accent: '#ffd166',
      border: '4px dashed #f4e3b2',
      shadow: 'none',
    };
  }
  return {
    bg: '#f1f2f5',
    card: '#ffffff',
    fg: '#161823',
    accent: '#fe2c55',
    border: '0 solid transparent',
    shadow: '0 24px 60px rgba(22,24,35,0.12)',
  };
}

function baseCss(): string {
  return `${FONT_FACE}
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { margin: 0; width: 1080px; height: 1920px; overflow: hidden; background: #f1f2f5; }
      #root { position: relative; width: 100%; height: 100%; overflow: hidden; font-family: "NotoSC", sans-serif; color: #161823; }
      .clip { position: absolute; inset: 0; }
      .f-beat { overflow: hidden; display: flex; align-items: center; justify-content: center; padding: 220px 96px 280px; }
      .f-card { width: 888px; border-radius: 36px; padding: 64px 56px; }
      .f-kicker { font-size: 40px; font-weight: 900; letter-spacing: 2px; }
      .f-label { font-size: 52px; font-weight: 900; margin-top: 18px; }
      .f-text { font-size: 64px; font-weight: 800; line-height: 1.38; margin-top: 30px; word-break: break-word; }
      .f-foot { position: absolute; left: 96px; right: 96px; bottom: 110px; display: flex; justify-content: space-between; font-size: 30px; font-weight: 700; opacity: 0.72; }
      .f-bar { width: 160px; height: 14px; border-radius: 999px; margin-top: 32px; transform-origin: left center; }
      .theme-a { background: ${themeCss('A').bg}; color: ${themeCss('A').fg}; }
      .theme-a .f-card { background: ${themeCss('A').card}; border: ${themeCss('A').border}; box-shadow: ${themeCss('A').shadow}; color: ${themeCss('A').fg}; }
      .theme-a .f-kicker { color: ${themeCss('A').accent}; }
      .theme-a .f-bar { background: ${themeCss('A').accent}; }
      .theme-b { background: ${themeCss('B').bg}; color: ${themeCss('B').fg}; }
      .theme-b .f-card { background: ${themeCss('B').card}; border: ${themeCss('B').border}; color: ${themeCss('B').fg}; }
      .theme-b .f-kicker { color: ${themeCss('B').accent}; }
      .theme-b .f-bar { background: ${themeCss('B').accent}; }
      .theme-c { background: ${themeCss('C').bg}; color: ${themeCss('C').fg}; }
      .theme-c .f-card { background: ${themeCss('C').card}; box-shadow: ${themeCss('C').shadow}; color: ${themeCss('C').fg}; }
      .theme-c .f-kicker { color: ${themeCss('C').accent}; }
      .theme-c .f-bar { background: ${themeCss('C').accent}; }
      .proto-tag { position: absolute; left: 96px; top: 96px; padding: 12px 28px; border-radius: 999px; font-size: 32px; font-weight: 900; background: #161823; color: #fff; }
      .statusbar { position: absolute; left: 84px; right: 84px; top: 54px; display: flex; justify-content: space-between; font-size: 34px; font-weight: 800; }`;
}

export function buildPrototypeHtml(beats: WorkflowBeat[]): string {
  const sample = beats.slice(0, 3);
  const styles: WorkflowStyle[] = ['A', 'B', 'C'];
  const segments: string[] = [];
  const clips: string[] = [];
  const animations: string[] = [];
  let time = 0;
  for (const style of styles) {
    const segmentStart = styles.indexOf(style) * 6;
    for (let i = 0; i < 3; i += 1) {
      const beat = sample[i] ?? { label: `Beat ${i + 1}`, text: '示例分镜文案', role: 'Hook' };
      const start = segmentStart + i * 2;
      const id = `p-${style}-${i + 1}`;
      const cls = style === 'A' ? 'theme-a' : style === 'B' ? 'theme-b' : 'theme-c';
      const tag = i === 0 ? `<div class="proto-tag">原型 ${style}</div>` : '';
      clips.push(`<div id="${id}" class="clip f-beat ${cls}" data-start="${start}" data-duration="2" data-track-index="1">
        ${tag}${style === 'C' ? '<div class="statusbar"><span>21:08</span><span>5G 100%</span></div>' : ''}
        <div id="${id}-card" class="f-card"><div class="f-kicker">0${i + 1} / ${esc(beat.role ?? '')}</div><div class="f-label">${esc(beat.label)}</div><div class="f-text">${esc(beat.text)}</div><div id="${id}-bar" class="f-bar"></div></div>
      </div>`);
      animations.push(`tl.fromTo("#${id}-card", { y: 36, scale: 0.97 }, { y: 0, scale: 1, duration: 0.35, ease: "power2.out" }, ${start + 0.08});`);
      animations.push(`tl.fromTo("#${id}-bar", { scaleX: 0.3 }, { scaleX: 1, duration: 0.3, ease: "power2.out" }, ${start + 0.2});`);
      time = start + 2;
    }
    segments.push(`<div hidden data-segment="${style}" data-start="${segmentStart}"></div>`);
  }
  return `<!doctype html>
<html lang="zh-CN" data-resolution="portrait">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <title>三套风格原型对比</title>
    <script src="assets/vendor/gsap.min.js"></script>
    <style>${baseCss()}</style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="18" data-width="1080" data-height="1920">
      ${segments.join('\n      ')}
      ${clips.join('\n      ')}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${animations.join('\n      ')}
      tl.to({}, { duration: 0.01 }, 17.99);
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>`;
}

export interface FinalHtmlOptions {
  title: string;
  style: WorkflowStyle;
  beats: WorkflowBeat[];
  totalDuration: number;
  voiceFiles: string[];
}

export function buildFinalHtml(options: FinalHtmlOptions): string {
  const { title, style, beats, totalDuration, voiceFiles } = options;
  const cls = style === 'A' ? 'theme-a' : style === 'B' ? 'theme-b' : 'theme-c';
  const scenes: string[] = [];
  const audios: string[] = [];
  const animations: string[] = [];
  audios.push(
    `<audio id="a-bgm" class="clip" src="assets/audio/bgm.wav" data-start="0" data-duration="${totalDuration.toFixed(2)}" data-track-index="4" data-volume="0.55"></audio>`,
  );
  beats.forEach((beat, i) => {
    const index = i + 1;
    const start = beat.start ?? 0;
    const duration = beat.duration ?? 5;
    const voiceStart = beat.voiceStart ?? start + 0.6;
    const audioDuration = Math.max(0.2, Number((beat.audioDuration ?? 1).toFixed(2)));
    const whooshStart = Math.max(0, start - 0.4);
    scenes.push(`<div id="f-b${index}" class="clip f-beat ${cls}" data-start="${start.toFixed(2)}" data-duration="${duration.toFixed(2)}" data-track-index="1">
        ${style === 'C' ? '<div class="statusbar"><span>21:08</span><span>5G 100%</span></div>' : ''}
        <div id="f-b${index}-card" class="f-card">
          <div class="f-kicker">0${index} / ${esc(beat.role)}</div>
          <div class="f-label">${esc(beat.label)}</div>
          <div class="f-text">${esc(beat.text)}</div>
          <div id="f-b${index}-bar" class="f-bar"></div>
        </div>
        <div class="f-foot"><span>${esc(title)}</span><span>${index} / ${beats.length}</span></div>
      </div>`);
    audios.push(
      `<audio id="v-${index}" class="clip" src="${esc(voiceFiles[i] ?? `assets/audio/voice-${index}.wav`)}" data-start="${voiceStart.toFixed(2)}" data-duration="${audioDuration}" data-track-index="3" data-volume="1"></audio>`,
    );
    audios.push(
      `<audio id="s-w${index}" class="clip" src="assets/audio/whoosh.wav" data-start="${whooshStart.toFixed(2)}" data-duration="0.62" data-track-index="5" data-volume="0.6"></audio>`,
    );
    audios.push(
      `<audio id="s-p${index}" class="clip" src="assets/audio/pop.wav" data-start="${(start + 0.15).toFixed(2)}" data-duration="0.13" data-track-index="6" data-volume="0.55"></audio>`,
    );
    animations.push(
      `tl.fromTo("#f-b${index}-card", { y: 46, scale: 0.97 }, { y: 0, scale: 1, duration: 0.45, ease: "power2.out" }, ${(start + 0.08).toFixed(2)});`,
    );
    animations.push(
      `tl.fromTo("#f-b${index}-bar", { scaleX: 0.35 }, { scaleX: 1, duration: 0.4, ease: "power2.out" }, ${(start + 0.22).toFixed(2)});`,
    );
  });
  const tailHold = Math.max(0.01, totalDuration - 0.01);
  return `<!doctype html>
<html lang="zh-CN" data-resolution="portrait">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <title>${esc(title)}</title>
    <script src="assets/vendor/gsap.min.js"></script>
    <style>${baseCss()}</style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${totalDuration.toFixed(2)}" data-width="1080" data-height="1920">
      ${scenes.join('\n      ')}
      ${audios.join('\n      ')}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      ${animations.join('\n      ')}
      tl.to({}, { duration: 0.01 }, ${tailHold.toFixed(2)});
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>`;
}
