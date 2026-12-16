import LZString from 'lz-string';
import mammoth from 'mammoth';
import {
  formatExamMinutes,
  getSafeSolutionVideoUrl,
  hasActiveStudentShuffle,
  hasAnyStudentResult,
  normalizeExamMinutes,
  normalizeMaxAttempts,
  resolveExamAntiCheatConfig,
  resolveExamResultOptions,
  resolveExamShuffleConfig,
  type ExamDraft,
  type ExamResultOptions,
  type FileImportSummary,
  type ParsedQuestion,
  type PortableExamPayload,
} from '../types/exam';
import {
  CHOICE_LETTERS,
  escapeHtml,
  extractLatexMetadata,
  parsePlainTextExam,
  renderRichMathHtml,
} from './mathParser';
import {
  applyAnswerKeysToExamLatex,
  extractWordHeaderMetadata,
  parseDocxAnswerKey,
  parseDocxExam,
  splitWordTextIntoRawQuestions,
} from './docxParser';
import { formatExamToExTestLatex } from './exTestConverter';
import { tryConvertTableToTkzTab, type BbtTableCell } from './bbtTableConverter';
import {
  runPerQuestionWordPipeline,
  type WordPipelineProgress,
} from './wordQuestionPipeline';

const PUBLIC_BASE_URL_KEY = 'math_exam_public_base_url';

export function isPrivateDevUrl(url: string): boolean {
  return /^https?:\/\/ais-dev-/i.test(url.trim());
}

export function normalizeShareableBaseUrl(url: string): string {
  return url
    .trim()
    .replace(/^https:\/\/ais-dev-/i, 'https://ais-pre-')
    .replace(/\/+$/, '');
}

export function getSavedCustomBaseUrl(): string {
  if (typeof window === 'undefined') return '';
  try {
    const saved = localStorage.getItem(PUBLIC_BASE_URL_KEY) || '';
    if (saved && !isPrivateDevUrl(saved)) {
      return saved.replace(/\/+$/, '');
    }
  } catch {
    // ignore storage errors
  }
  return '';
}

export function saveCustomBaseUrl(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = url.trim().replace(/\/+$/, '');
    if (!trimmed || isPrivateDevUrl(trimmed)) {
      localStorage.removeItem(PUBLIC_BASE_URL_KEY);
    } else {
      localStorage.setItem(PUBLIC_BASE_URL_KEY, trimmed);
    }
  } catch {
    // ignore storage errors
  }
}

export function getBaseWebUrl(): string {
  if (typeof window === 'undefined') return '';
  const custom = getSavedCustomBaseUrl();
  if (custom) return custom;
  const raw = `${window.location.origin}${window.location.pathname}`.replace(/\/+$/, '');
  // Never export the private AI Studio developer URL (ais-dev-...) which returns 403 for students/other devices.
  return normalizeShareableBaseUrl(raw);
}

/** Short cloud-synced web link (?de=<code>) — collects submissions into teacher's Statistics dashboard */
export function buildOnlineExamUrl(code: string, customBase?: string): string {
  const base = normalizeShareableBaseUrl(customBase || getBaseWebUrl());
  return `${base}/?de=${encodeURIComponent(code.trim().toLowerCase())}`;
}

/** Self-contained portable web link (#web=<lz-compressed>) — opens anywhere without database lookup or login */
export function encodePortableExamUrl(
  draft: Pick<
    ExamDraft,
    | 'code'
    | 'name'
    | 'school'
    | 'cls'
    | 'minutes'
    | 'show'
    | 'resultOptions'
    | 'shuffleOptions'
    | 'solutionVideoUrl'
    | 'maxAttempts'
    | 'antiCheat'
  >,
  parsedQs: ParsedQuestion[],
  includeAnswers: boolean,
  customBase?: string,
): { url: string; charCount: number; qrCompatible: boolean } {
  const baseOpts = resolveExamResultOptions(draft, { defaultRequireLogin: false });
  const shuffleCfg = resolveExamShuffleConfig(draft);
  const antiCheatCfg = resolveExamAntiCheatConfig(draft);
  const safeVideoUrl = getSafeSolutionVideoUrl(draft.solutionVideoUrl);
  const normalizedMaxAttempts = normalizeMaxAttempts(draft.maxAttempts);
  const effectiveOpts: ExamResultOptions = includeAnswers
    ? hasAnyStudentResult(baseOpts)
      ? { ...baseOpts, requireLoginForResults: false }
      : {
          showScore: true,
          showCorrectWrong: true,
          showAnswerKey: true,
          showSolutions: parsedQs.some((q) => Boolean(q.sol)),
          requireLoginForResults: false,
        }
    : {
        showScore: false,
        showCorrectWrong: false,
        showAnswerKey: false,
        showSolutions: false,
        requireLoginForResults: false,
      };
  const showResults = hasAnyStudentResult(effectiveOpts);
  const sols = effectiveOpts.showSolutions ? parsedQs.map((q) => String(q.sol ?? '')) : [];

  const payload: PortableExamPayload = {
    v: 1,
    code: draft.code || 'web',
    name: draft.name || 'Đề kiểm tra Toán',
    school: draft.school || '',
    cls: draft.cls || '',
    minutes: normalizeExamMinutes(draft.minutes),
    show: showResults,
    resultOptions: effectiveOpts,
    ...(hasActiveStudentShuffle(shuffleCfg) ? { shuffleOptions: shuffleCfg } : {}),
    ...(antiCheatCfg.enabled ? { antiCheat: antiCheatCfg } : {}),
    ...(safeVideoUrl ? { solutionVideoUrl: safeVideoUrl } : {}),
    ...(normalizedMaxAttempts > 0 ? { maxAttempts: normalizedMaxAttempts } : {}),
    qs: parsedQs.map(({ type, t, o }) => ({ type, t, o })),
    ans: showResults ? parsedQs.map((q) => q.a) : [],
    ...(sols.some(Boolean) ? { sols } : {}),
  };

  const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(payload));
  const base = normalizeShareableBaseUrl(customBase || getBaseWebUrl());
  const url = `${base}/#web=${compressed}`;
  return {
    url,
    charCount: url.length,
    qrCompatible: url.length <= 2400,
  };
}

export function decodePortableExamFromHash(hash: string): PortableExamPayload | null {
  const match = hash.match(/^#web=([A-Za-z0-9+$\-_%]+)$/);
  if (!match) return null;
  try {
    const json = LZString.decompressFromEncodedURIComponent(match[1]);
    if (!json) return null;
    const data = JSON.parse(json) as Partial<PortableExamPayload>;
    if (data.v !== 1 || !Array.isArray(data.qs) || data.qs.length === 0) {
      return null;
    }
    const resultOptions = resolveExamResultOptions(
      { show: Boolean(data.show), resultOptions: data.resultOptions },
      { defaultRequireLogin: false },
    );
    return {
      v: 1,
      code: String(data.code || 'web'),
      name: String(data.name || 'Đề kiểm tra Toán'),
      school: String(data.school || ''),
      cls: String(data.cls || ''),
      minutes: normalizeExamMinutes(data.minutes),
      show: Boolean(data.show) || hasAnyStudentResult(resultOptions),
      resultOptions,
      ...(data.shuffleOptions
        ? { shuffleOptions: resolveExamShuffleConfig({ shuffleOptions: data.shuffleOptions }) }
        : {}),
      ...(data.antiCheat
        ? { antiCheat: resolveExamAntiCheatConfig({ antiCheat: data.antiCheat }) }
        : {}),
      ...(getSafeSolutionVideoUrl(data.solutionVideoUrl)
        ? { solutionVideoUrl: getSafeSolutionVideoUrl(data.solutionVideoUrl) }
        : {}),
      maxAttempts: normalizeMaxAttempts(data.maxAttempts),
      qs: data.qs.slice(0, 120).map((q) => ({
        type: q.type === 'tf' || q.type === 'sa' || q.type === 'tl' ? q.type : 'mc',
        t: String(q.t ?? ''),
        o: Array.isArray(q.o) ? q.o.slice(0, 4).map(String) : [],
      })),
      ans: Array.isArray(data.ans) ? data.ans.slice(0, 120).map(String) : [],
      ...(Array.isArray(data.sols)
        ? { sols: data.sols.slice(0, 120).map(String) }
        : {}),
    };
  } catch {
    return null;
  }
}

export function buildShareMessage(
  examName: string,
  cls: string,
  minutes: number,
  url: string,
  code?: string,
): string {
  const lines = [
    `Đề thi Toán online: ${examName}${cls ? ` - Lớp ${cls}` : ''}`,
    `Thời gian làm bài: ${formatExamMinutes(minutes, true)}`,
    ...(code ? [`Mã đề: ${code}`] : []),
    `Link vào làm bài: ${url}`,
  ];
  return lines.join('\n');
}

export function buildIframeSnippet(url: string, title: string): string {
  const safeTitle = title.replace(/"/g, '&quot;');
  return `<iframe src="${url}" title="${safeTitle}" width="100%" height="780" style="border:1px solid #cdd9d2;border-radius:10px;" loading="lazy"></iframe>`;
}

export function triggerFileDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export function slugifyFilename(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'de-thi-toan'
  );
}

/** Exports a complete standalone single-file HTML web page that teachers can host anywhere or send directly */
export function generateStandaloneExamHtml(
  draft: Pick<
    ExamDraft,
    'code' | 'name' | 'school' | 'cls' | 'minutes' | 'show' | 'resultOptions' | 'shuffleOptions'
  >,
  parsedQs: ParsedQuestion[],
  includeAnswers: boolean,
): string {
  const baseOpts = resolveExamResultOptions(draft, { defaultRequireLogin: false });
  const shuffleCfg = resolveExamShuffleConfig(draft);
  const effectiveOpts: ExamResultOptions = includeAnswers
    ? hasAnyStudentResult(baseOpts)
      ? { ...baseOpts, requireLoginForResults: false }
      : {
          showScore: true,
          showCorrectWrong: true,
          showAnswerKey: true,
          showSolutions: parsedQs.some((q) => Boolean(q.sol)),
          requireLoginForResults: false,
        }
    : {
        showScore: false,
        showCorrectWrong: false,
        showAnswerKey: false,
        showSolutions: false,
        requireLoginForResults: false,
      };
  const showResults = hasAnyStudentResult(effectiveOpts);

  const renderedQuestions = parsedQs.map((q) => ({
    type: q.type,
    tHtml: renderRichMathHtml(q.t),
    oHtml: q.o.map((opt) => renderRichMathHtml(opt)),
    solHtml: effectiveOpts.showSolutions && q.sol ? renderRichMathHtml(q.sol) : '',
  }));

  const examData = {
    name: draft.name || 'Đề kiểm tra Toán',
    school: draft.school || '',
    cls: draft.cls || '',
    minutes: normalizeExamMinutes(draft.minutes),
    show: showResults,
    opts: effectiveOpts,
    shuffle: shuffleCfg,
    qs: renderedQuestions,
    ans: showResults ? parsedQs.map((q) => q.a) : [],
  };

  // Safely escape </script> inside JSON embedded in HTML
  const safeJson = JSON.stringify(examData).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(examData.name)} — Phòng thi Toán online</title>
<link href="https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@400;600;700&family=IBM+Plex+Mono:wght@500;600&display=swap" rel="stylesheet">
<style>
:root{--bg:#f3f6f4;--card:#fff;--ink:#17231e;--muted:#52665d;--line:#cdd9d2;--board:#14503c;--chalk:#f2c14e;--accent:#14503c;color-scheme:light}
@media(prefers-color-scheme:dark){:root{--bg:#101714;--card:#18221e;--ink:#e6eee9;--muted:#9cb2a6;--line:#34463d;--accent:#8fd3b6;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 'Be Vietnam Pro',system-ui,sans-serif}
header{background:var(--board);color:#fff;padding:16px 20px;border-bottom:4px solid var(--chalk)}
header .wrap{max-width:960px;margin:auto;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
header h1{margin:0;font-size:20px}
header .meta{font-size:13px;opacity:.9}
main{max-width:960px;margin:auto;padding:24px 20px 64px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin-bottom:14px;overflow-x:auto}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin:14px 0}
label.fld{display:block;font-weight:600;font-size:14px}
input[type=text]{display:block;width:100%;margin-top:6px;padding:10px 12px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);font:inherit}
button{font:inherit;font-weight:600;padding:10px 18px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer}
button.go{background:var(--board);color:#fff;border-color:var(--board)}
.timer{position:sticky;top:0;z-index:10;background:var(--card);padding:12px 16px 10px;margin-bottom:16px;border:1px solid var(--line);border-radius:12px;box-shadow:0 4px 14px rgba(0,0,0,.06)}
.timer-row{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.timer-meta{font-weight:700;font-size:14px;color:var(--ink)}
.timer-box{text-align:right;font-family:'IBM Plex Mono',monospace;font-variant-numeric:tabular-nums;color:var(--accent)}
.timer-val{font-size:28px;font-weight:800;line-height:1;letter-spacing:-.02em}
.timer-lbl{font-family:inherit;font-size:11px;font-weight:700;margin-top:3px;opacity:.9}
.timer.warn{border-color:#d97706;background:#fffbeb}.timer.warn .timer-box{color:#b45309}
.timer.crit{border-color:#dc2626;background:#fef2f2}.timer.crit .timer-box{color:#b42318}
.timer-track{height:6px;width:100%;background:rgba(0,0,0,.08);border-radius:999px;overflow:hidden;margin-top:10px}
.timer-fill{height:100%;width:100%;transform-origin:left;background:var(--accent);transition:transform .5s ease}
.timer.warn .timer-fill{background:#d97706}.timer.crit .timer-fill{background:#dc2626}
.opt{display:flex;gap:10px;align-items:flex-start;margin:8px 0;cursor:pointer}
.opt input{position:absolute;opacity:0}
.opt i{flex:none;width:28px;height:28px;border:2px solid var(--accent);border-radius:50%;display:grid;place-items:center;font-style:normal;font-weight:700;font-size:13px}
.opt input:checked+i{background:var(--accent);color:var(--card)}
.tf-row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:8px 0;border-top:1px solid var(--line);flex-wrap:wrap}
.tf-btns{display:flex;gap:10px}
.math-fig{display:block;max-width:100%;height:auto;margin:10px auto;stroke:currentColor;stroke-width:2.2;fill:none}
.math-fig text{fill:currentColor;stroke:none;font-size:13px;font-weight:600}
.math-bbt{position:relative;margin:10px auto;font-weight:600;white-space:nowrap}
.math-bbt .math-fig{margin:0;max-width:none}
.math-bbt span{position:absolute;transform:translate(-50%,-50%)}
.math-tikz{position:relative;margin:10px auto;font-size:13px;font-weight:500;white-space:nowrap}
.math-tikz .math-fig{margin:0;max-width:none}
.math-tikz-lbl{position:absolute;line-height:1.1;pointer-events:none}
img.math-fig{stroke:none;background:#fff;border-radius:6px;padding:4px}
.math-tb{width:auto;min-width:max-content;margin:12px auto;border-collapse:collapse;font-size:1rem;line-height:1.45}
.math-tb td{padding:8px 14px;white-space:nowrap;vertical-align:middle}
.math-tb.bd td{border:1.5px solid currentColor}
mjx-container[jax="SVG"]{display:inline;line-height:0;vertical-align:baseline}
mjx-container[jax="SVG"]>svg{display:inline!important;vertical-align:baseline;max-width:100%;overflow:visible}
.math-tb mjx-container[jax="SVG"],.math-bbt mjx-container[jax="SVG"],.math-tikz mjx-container[jax="SVG"]{white-space:nowrap;font-size:1em}
.math-tb mjx-container[jax="SVG"]>svg,.math-bbt mjx-container[jax="SVG"]>svg,.math-tikz mjx-container[jax="SVG"]>svg{max-width:none!important}
mjx-container[jax="SVG"][display="true"]{display:block;line-height:normal;overflow-x:auto;overflow-y:hidden;margin:.65em 0;text-align:center}
mjx-container[jax="SVG"][display="true"]>svg{display:inline-block!important}
.ok{color:#0f766e;font-weight:600}.bad{color:#b91c1c;font-weight:600}
</style>
<script>window.MathJax={tex:{inlineMath:[['$','$'],['\\\\(','\\\\)']],macros:{heva:['\\\\left\\\\{\\\\begin{aligned}#1\\\\end{aligned}\\\\right.',1],hoac:['\\\\left[\\\\begin{aligned}#1\\\\end{aligned}\\\\right.',1],vv:['\\\\overrightarrow{#1}',1]}},startup:{typeset:false}};</script>
<script defer src="https://cdnjs.cloudflare.com/ajax/libs/mathjax/3.2.2/es5/tex-svg.js"></script>
</head>
<body>
<header><div class="wrap"><h1>${escapeHtml(examData.name)}</h1><div class="meta">${escapeHtml([examData.school, examData.cls, formatExamMinutes(examData.minutes), `${examData.qs.length} câu`].filter(Boolean).join(' · '))}</div></div></header>
<main id="app"></main>
<script>
const EXAM=${safeJson};
const L=${JSON.stringify(CHOICE_LETTERS)};
const app=document.getElementById('app');
const typeset=()=>window.MathJax?.typesetPromise?.([app]).catch(()=>{});
const norm=s=>String(s||'').replace(/\\s/g,'').replace('.',',').toLowerCase();
function part(q,key,a=''){
  if(q.type==='mc')return[a===key&&key?.25:0,.25];
  if(q.type==='sa')return[norm(a)===norm(key)&&key?.5:0,.5];
  if(q.type==='tf'){const n=[0,1,2,3].filter(k=>a[k]&&a[k]===key[k]).length;return[[0,.1,.25,.5,1][n],1]}
  return[0,0];
}
function permArr(n){
  const a=Array.from({length:n},(_,i)=>i);
  if(n<=1)return a;
  for(let t=0;t<4;t++){
    for(let i=n-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));const x=a[i];a[i]=a[j];a[j]=x}
    if(a.some((v,i)=>v!==i))return a;
  }
  const x=a[0];a[0]=a[1];a[1]=x;return a;
}
function buildRunExam(){
  const sh=EXAM.shuffle;
  if(!sh||!sh.enabled)return{qs:EXAM.qs,ans:EXAM.ans};
  const mc=[],tf=[],sa=[],tl=[];
  EXAM.qs.forEach((q,i)=>{if(q.type==='mc')mc.push(i);else if(q.type==='tf')tf.push(i);else if(q.type==='sa')sa.push(i);else tl.push(i)});
  const shuf=arr=>arr.length>=2?permArr(arr.length).map(k=>arr[k]):arr;
  const order=[...(sh.shuffleMcQuestions?shuf(mc):mc),...(sh.shuffleTfQuestions?shuf(tf):tf),...(sh.shuffleSaQuestions?shuf(sa):sa),...tl];
  const fixedRx=/(?:cả\\s+(?:hai|ba|bốn|2|3|4|[a-d]\\s*(?:và|,|&)\\s*[a-d])|tất\\s+cả\\s+(?:các\\s+)?(?:đáp\\s+án|phương\\s+án|câu|ý)\\s+trên|các\\s+(?:đáp\\s+án|phương\\s+án)\\s+trên)/i;
  const qs=[],ans=[];
  order.forEach(idx=>{
    const q=EXAM.qs[idx];const k=EXAM.ans[idx]||'';
    if(q.type==='mc'&&sh.shuffleMcOptions&&q.oHtml.length>=2&&!q.oHtml.some(h=>fixedRx.test(h))){
      const p=permArr(q.oHtml.length);
      const ci=L.indexOf(String(k).trim().toUpperCase());
      const di=ci>=0?p.indexOf(ci):-1;
      qs.push({...q,oHtml:p.map(x=>q.oHtml[x])});
      ans.push(di>=0?L[di]:k);
    }else if(q.type==='tf'&&sh.shuffleTfOptions&&q.oHtml.length>=2){
      const p=permArr(q.oHtml.length);
      qs.push({...q,oHtml:p.map(x=>q.oHtml[x])});
      ans.push(k?p.map(x=>k[x]||'-').join(''):'');
    }else{qs.push(q);ans.push(k)}
  });
  return{qs,ans:EXAM.ans.length?ans:[]};
}
let RUN={qs:EXAM.qs,ans:EXAM.ans};
function score(ans){
  let g=0,m=0;
  RUN.qs.forEach((q,i)=>{const[x,y]=part(q,RUN.ans[i]||'',ans[i]||'');g+=x;m+=y});
  return m?Math.round(g/m*1000)/100:0;
}
function renderStart(){
  app.innerHTML='<div class="card"><h2 style="margin-top:0">Thông tin học sinh</h2><div class="grid"><label class="fld">Họ và tên<input id="sn" type="text" placeholder="Nhập họ và tên"></label><label class="fld">Lớp<input id="sc" type="text" value="'+EXAM.cls.replace(/"/g,'&quot;')+'"></label></div><button class="go" id="goBtn">Bắt đầu làm bài</button></div>';
  document.getElementById('goBtn').onclick=()=>{
    const name=document.getElementById('sn').value.trim();
    const cls=document.getElementById('sc').value.trim();
    if(!name){alert('Em hãy nhập họ và tên.');return}
    startExam(name,cls);
  };
}
function startExam(name,cls){
  RUN=buildRunExam();
  const isUntimed=!EXAM.minutes||EXAM.minutes<=0;
  const end=isUntimed?0:Date.now()+EXAM.minutes*60000;
  let iv=null;
  const secTitle={mc:'Câu trắc nghiệm nhiều phương án lựa chọn',tf:'Câu trắc nghiệm đúng sai',sa:'Câu trắc nghiệm trả lời ngắn',tl:'Tự luận'};
  const romans=['I','II','III','IV'];
  let secNum=0,prevType='';
  const qsHtml=RUN.qs.map((q,i)=>{
    let hdr='';
    if(q.type!==prevType){
      prevType=q.type;
      const cnt=RUN.qs.filter(x=>x.type===q.type).length;
      hdr='<div style="margin:18px 0 10px;padding:10px 14px;border-left:4px solid var(--accent);background:rgba(20,80,60,.08);border-radius:0 8px 8px 0;font-weight:700;color:var(--accent)">PHẦN '+(romans[secNum++]||secNum)+'. '+(secTitle[q.type]||'Câu hỏi')+' ('+cnt+' câu)</div>';
    }
    let body=hdr+'<div class="card"><b>Câu '+(i+1)+'.</b> <div style="white-space:pre-line;margin-top:4px">'+q.tHtml+'</div>';
    if(q.type==='mc'){
      body+=q.oHtml.map((o,k)=>'<label class="opt"><input type="radio" name="q'+i+'" value="'+L[k]+'"><i>'+L[k]+'</i><span>'+o+'</span></label>').join('');
    }else if(q.type==='tf'){
      body+=q.oHtml.map((o,k)=>'<div class="tf-row"><span>'+'abcd'[k]+') '+o+'</span><div class="tf-btns"><label class="opt"><input type="radio" name="q'+i+'_'+k+'" value="D"><i>Đ</i></label><label class="opt"><input type="radio" name="q'+i+'_'+k+'" value="S"><i>S</i></label></div></div>').join('');
    }else if(q.type==='sa'){
      body+='<input type="text" name="q'+i+'" placeholder="Nhập đáp án câu '+(i+1)+'">';
    }
    return body+'</div>';
  }).join('');
  app.innerHTML='<div class="timer" id="tbar"><div class="timer-row"><div class="timer-meta">'+name+(cls?' · '+cls:'')+'</div><div class="timer-box"><div class="timer-val" id="clk">--:--</div><div class="timer-lbl" id="clklbl">'+(isUntimed?'Làm tự do · Đã làm':'Thời gian còn lại')+'</div></div></div>'+(isUntimed?'':'<div class="timer-track"><div class="timer-fill" id="tfill"></div></div>')+'</div>'+qsHtml+'<button class="go" id="sub">Nộp bài</button>';
  typeset();
  let confirmClick=false;
  const finish=()=>{
    if(iv)clearInterval(iv);
    const getVal=nm=>app.querySelector('[name="'+nm+'"]:checked')?.value||'-';
    const ans=RUN.qs.map((q,i)=>q.type==='tf'?[0,1,2,3].map(k=>getVal('q'+i+'_'+k)).join(''):q.type==='sa'?(app.querySelector('[name="q'+i+'"]')?.value||''):q.type==='mc'?getVal('q'+i):'');
    const opts=EXAM.opts||{showScore:EXAM.show,showCorrectWrong:EXAM.show,showAnswerKey:EXAM.show,showSolutions:false};
    const sc=EXAM.show&&opts.showScore?score(ans):null;
    const showDetails=EXAM.show&&(opts.showCorrectWrong||opts.showAnswerKey||opts.showSolutions);
    let rev='';
    if(showDetails){
      rev=RUN.qs.map((q,i)=>{
        const[g,m]=part(q,RUN.ans[i]||'',ans[i]||'');
        const ok=m>0&&g===m;
        const statusHtml=opts.showCorrectWrong?' — <span class="'+(ok?'ok':'bad')+'">'+(ok?'Đúng hoàn toàn':'Chưa đạt trọn điểm')+' ('+g+'/'+m+')</span>':'';
        const keyHtml=opts.showAnswerKey?' · Đáp án đúng: <b>'+(RUN.ans[i]||'–')+'</b>':'';
        const solHtml=opts.showSolutions&&q.solHtml?'<div style="margin-top:10px;padding:10px 12px;border-left:3px solid var(--accent);background:rgba(20,80,60,.06);border-radius:6px"><div style="font-weight:700;font-size:13px;color:var(--accent);margin-bottom:4px">Lời giải chi tiết</div><div>'+q.solHtml+'</div></div>':'';
        return '<div class="card"><b>Câu '+(i+1)+'</b>'+statusHtml+'<div style="margin-top:6px;font-size:14px">Bài làm: <b>'+(ans[i]||'Chưa trả lời')+'</b>'+keyHtml+'</div>'+solHtml+'</div>';
      }).join('');
    }
    const scoreBlock=!EXAM.show?'<p>Bài làm đã ghi nhận. Giáo viên sẽ công bố điểm sau khi tổng hợp.</p>':(sc!==null?'<p style="font-size:22px">Điểm của em: <b>'+sc+'/10</b></p>':'')+(EXAM.show&&!showDetails?'<p style="color:var(--muted);font-size:13px">Chế độ hiện tại chỉ hiển thị điểm số (ẩn chi tiết câu đúng/sai và đáp án).</p>':'');
    app.innerHTML='<div class="card"><h2 style="margin-top:0">Đã hoàn thành bài thi</h2><p>Học sinh: <b>'+name+'</b>'+(cls?' · Lớp <b>'+cls+'</b>':'')+'</p>'+scoreBlock+'</div>'+rev;
    typeset();
  };
  document.getElementById('sub').onclick=function(){if(confirmClick)return finish();confirmClick=true;this.textContent='Bấm lần nữa để xác nhận nộp bài'};
  const fmt=s=>{const h=Math.floor(s/3600),m=Math.floor((s%3600)/60),sc=s%60;return(h>0?String(h).padStart(2,'0')+':':'')+String(m).padStart(2,'0')+':'+String(sc).padStart(2,'0')};
  if(isUntimed){
    const st=Date.now();
    const tickFree=()=>{const el=document.getElementById('clk');if(el)el.textContent=fmt(Math.max(0,Math.floor((Date.now()-st)/1000)))};
    iv=setInterval(tickFree,1000);
    tickFree();
  }else{
    const totalSec=Math.max(1,EXAM.minutes*60);
    const warnAt=Math.min(300,Math.max(120,Math.floor(totalSec*0.2)));
    const tick=()=>{
      const s=Math.max(0,Math.round((end-Date.now())/1000));
      const el=document.getElementById('clk');
      const lbl=document.getElementById('clklbl');
      const bar=document.getElementById('tbar');
      const fill=document.getElementById('tfill');
      if(el)el.textContent=fmt(s);
      if(fill)fill.style.transform='scaleX('+(s/totalSec)+')';
      if(bar){
        bar.classList.toggle('crit',s<=120);
        bar.classList.toggle('warn',s>120&&s<=warnAt);
      }
      if(lbl)lbl.textContent=s<=120?'Khẩn cấp · Sắp tự động nộp bài':s<=warnAt?'Còn ít thời gian · Chú ý soát bài':'Còn '+Math.round((s/totalSec)*100)+'% thời gian';
      if(!s)finish();
    };
    iv=setInterval(tick,1000);
    tick();
  }
}
window.addEventListener('DOMContentLoaded',renderStart);
</script>
</body>
</html>`;
}

function convertDocxHtmlToStructuredText(html: string): {
  text: string;
  imageCount: number;
  tableCount: number;
} {
  const parser = new DOMParser();
  const dom = parser.parseFromString(html, 'text/html');
  let imageCount = 0;
  let tableCount = 0;

  const fullDocText = (dom.body.textContent || '').replace(/\u00A0/g, ' ');
  const docHasExplicitQuestionHeaders = /(?:^|\s)(?:Câu|Bài|Question|Problem)\s*\d+/i.test(fullDocText);
  let currentDocSection: 'mc' | 'tf' | 'sa' | 'auto' = 'auto';

  const updateSectionFromText = (txt: string) => {
    const m = txt.match(/^\s*(?:PHẦN|Phần)\s+(I{1,3}|[1-3])\b(.*)$/);
    if (!m) return;
    const tag = m[1].toUpperCase();
    const desc = m[2].toLowerCase();
    if (desc.includes('đúng') || desc.includes('sai') || tag === 'II' || tag === '2') {
      currentDocSection = 'tf';
    } else if (desc.includes('ngắn') || desc.includes('điền') || tag === 'III' || tag === '3') {
      currentDocSection = 'sa';
    } else if (tag === 'I' || tag === '1') {
      currentDocSection = 'mc';
    }
  };

  const serializeNode = (node: Node, listDepth = 0): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent ?? '';
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();

    if (tag === 'br') return '\n';

    if (tag === 'img') {
      const src = el.getAttribute('src') || '';
      if (src.startsWith('data:image/')) {
        imageCount++;
        return `\n\\hinh{${src}}\n`;
      }
      return '';
    }

    if (tag === 'sup') {
      const inner = Array.from(el.childNodes)
        .map((c) => serializeNode(c, listDepth))
        .join('')
        .trim();
      return inner ? `^{${inner}}` : '';
    }
    if (tag === 'sub') {
      const inner = Array.from(el.childNodes)
        .map((c) => serializeNode(c, listDepth))
        .join('')
        .trim();
      return inner ? `_{${inner}}` : '';
    }

    // Handle Word automatic numbered lists (<ol>) cleanly for BOTH question lists AND 4-option lists!
    if (tag === 'ol') {
      const directItems = Array.from(el.children).filter((c) => c.tagName.toLowerCase() === 'li');
      const startAttr = Number(el.getAttribute('start')) || 1;
      const listType = (el.getAttribute('type') || '').trim();

      return (
        directItems
          .map((li, idx) => {
            const content = Array.from(li.childNodes)
              .map((c) => serializeNode(c, listDepth + 1))
              .join('')
              .trim();
            if (!content) return '';
            // If item already explicitly starts with Câu/Bài/A./a), keep verbatim
            if (/^(?:Câu|Bài|Question|PHẦN|Phần|[A-D][.)]|[a-d][).])\s*/i.test(content)) {
              return `${content}\n`;
            }

            const isFourItemList = directItems.length === 4;
            const isOptionList =
              listType === 'A' ||
              listType === 'a' ||
              (isFourItemList && (listDepth > 0 || docHasExplicitQuestionHeaders));

            if (isOptionList) {
              if (listType === 'a' || (listType !== 'A' && currentDocSection === 'tf')) {
                const letter = 'abcd'[idx] || String(startAttr + idx);
                return `${letter}) ${content}\n`;
              }
              const letter = CHOICE_LETTERS[idx] || String(startAttr + idx);
              return `${letter}. ${content}\n`;
            }

            // Top-level numbered list when document has NO explicit "Câu N." headings => treat as "Câu N."
            if (listDepth === 0 && !docHasExplicitQuestionHeaders) {
              return `Câu ${startAttr + idx}. ${content}\n`;
            }
            return `${startAttr + idx}. ${content}\n`;
          })
          .join('') + '\n'
      );
    }

    if (tag === 'table') {
      const rawText = (el.textContent || '').replace(/\u00A0/g, ' ');
      const rows = Array.from(el.querySelectorAll(':scope > tbody > tr, :scope > thead > tr, :scope > tr')).map((tr) =>
        Array.from(tr.querySelectorAll(':scope > th, :scope > td')).map((td) =>
          Array.from(td.childNodes)
            .map((c) => serializeNode(c, listDepth))
            .join('')
            .replace(/\u00A0/g, ' ')
            .trim(),
        ),
      );

      // Layout table containing exam questions ("Câu 1.", "Câu 2.") -> flatten cleanly so ZERO questions are hidden!
      if (/(?:Câu|Bài)\s*\d+\s*[.:)]/i.test(rawText)) {
        return '\n' + rows.map((r) => r.filter(Boolean).join('\n')).join('\n') + '\n';
      }

      // Option-layout table (borderless 2x2 or 1x4 table holding A. B. C. D. or a) b) c) d)) -> flatten cells!
      const hasMcOptions =
        /\bA\s*[.)]/.test(rawText) && /\bB\s*[.)]/.test(rawText) && (/\bC\s*[.)]/.test(rawText) || /\bD\s*[.)]/.test(rawText));
      const hasTfOptions =
        /(?:^|\s)a\s*[).]/.test(rawText) && /(?:^|\s)b\s*[).]/.test(rawText) && /(?:^|\s)c\s*[).]/.test(rawText);
      if (hasMcOptions || hasTfOptions) {
        return '\n' + rows.map((r) => r.filter(Boolean).join('\n')).join('\n') + '\n';
      }

      // Bảng biến thiên (BBT) / Bảng xét dấu in Word table -> convert directly to tkz-tab TikZ (never tabular or key table!)
      const bbtCellRows: BbtTableCell[][] = Array.from(
        el.querySelectorAll(':scope > tbody > tr, :scope > thead > tr, :scope > tr'),
      ).map((tr) =>
        Array.from(tr.querySelectorAll(':scope > th, :scope > td')).map((td) => {
          const text = Array.from(td.childNodes)
            .map((c) => serializeNode(c, listDepth))
            .join('')
            .replace(/\u00A0/g, ' ')
            .trim();
          const colSpan = Math.max(1, Number(td.getAttribute('colspan') || '1') || 1);
          const vAlignAttr = (td.getAttribute('valign') || '').toLowerCase();
          const vAlign: 'top' | 'center' | 'bottom' | '' =
            vAlignAttr === 'top' || vAlignAttr === 'bottom' || vAlignAttr === 'center'
              ? vAlignAttr
              : vAlignAttr === 'middle'
                ? 'center'
                : '';
          return { text, colSpan, vAlign };
        }),
      );
      const bbtTikz = tryConvertTableToTkzTab(bbtCellRows);
      if (bbtTikz) {
        return `\n${bbtTikz}\n`;
      }

      // Answer-key table (rows of question numbers & A/B/C/D answers) -> flatten as tab-separated pairs
      const looksLikeKeyTable =
        rows.length >= 2 &&
        rows.every((r) => r.every((cell) => cell.length <= 24)) &&
        /\b[1-9]\d?\b/.test(rawText) &&
        /\b[A-D]\b/.test(rawText);
      if (looksLikeKeyTable) {
        // Handle vertical 2-row blocks: [1, 2, 3, ...] followed by [A, B, C, ...]
        const pairs: string[] = [];
        for (let r = 0; r < rows.length - 1; r++) {
          const top = rows[r];
          const bot = rows[r + 1];
          const topIsNums = top.filter((c) => /^\d{1,3}$/.test(c)).length >= 2;
          const botIsAns = bot.filter((c) => /^([A-D]|[ĐDSđds]{4}|-?\d+(?:[.,]\d+)?)$/i.test(c)).length >= 2;
          if (topIsNums && botIsAns) {
            for (let c = 0; c < Math.min(top.length, bot.length); c++) {
              if (/^\d{1,3}$/.test(top[c]) && bot[c]) {
                pairs.push(`${top[c]}: ${bot[c]}`);
              }
            }
            r++;
          }
        }
        if (pairs.length >= 2) {
          return '\n' + pairs.join('  ') + '\n';
        }
        return '\n' + rows.map((r) => r.join('  ')).join('\n') + '\n';
      }

      // Genuine math/statistics data table -> convert to LaTeX tabular
      tableCount++;
      const colCount = Math.max(1, ...rows.map((r) => r.length));
      const spec = '|' + Array(colCount).fill('c').join('|') + '|';
      const body = rows
        .map((r) => `\\hline\n${r.map((cell) => cell.replace(/\s+/g, ' ')).join(' & ')} \\\\`)
        .join('\n');
      return `\n\\begin{tabular}{${spec}}\n${body}\n\\hline\n\\end{tabular}\n`;
    }

    const inner = Array.from(el.childNodes)
      .map((c) => serializeNode(c, listDepth))
      .join('');

    // Vietnamese teachers frequently underline an option label (e.g. <u>A.</u> or <u>A</u>) to mark the answer key
    if (tag === 'u') {
      const trimmed = inner.trim();
      if (/^[A-D][.)]?$/i.test(trimmed)) {
        return `[[TRUE]]${inner}`;
      }
      return inner;
    }

    if (tag === 'p' || tag === 'div' || tag === 'li' || /^h[1-6]$/.test(tag)) {
      updateSectionFromText(inner.replace(/\u00A0/g, ' '));
      return `${inner}\n`;
    }

    return inner;
  };

  const text = Array.from(dom.body.childNodes)
    .map((c) => serializeNode(c, 0))
    .join('')
    .replace(/\u00A0/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text, imageCount, tableCount };
}

type PdfJsLibLike = {
  GlobalWorkerOptions?: { workerSrc: string };
  getDocument: (src: { data: ArrayBuffer }) => {
    promise: Promise<{
      numPages: number;
      getPage: (p: number) => Promise<{
        getTextContent: () => Promise<{
          items: Array<{ str?: string; hasEOL?: boolean; width?: number; transform?: number[] }>;
        }>;
      }>;
    }>;
  };
};

async function waitForPdfJs(timeoutMs = 3500): Promise<PdfJsLibLike | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const lib = (window as unknown as { pdfjsLib?: PdfJsLibLike }).pdfjsLib;
    if (lib) return lib;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

async function arrayBufferToBase64(buf: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buf);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function callServerConvertExTest(payload: {
  mode: 'pdf' | 'image' | 'word_text';
  mimeType?: string;
  dataBase64?: string;
  structuredText?: string;
  fileName: string;
}): Promise<
  | {
      available: true;
      latex: string;
      meta?: FileImportSummary['detectedMeta'];
    }
  | { available: false }
> {
  let response: Response;
  try {
    response = await fetch('/api/convert-extest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch {
    return { available: false };
  }

  // Static-only hosting (e.g. SPA host without Express API routes)
  if (response.status === 404) {
    return { available: false };
  }

  const data = (await response.json().catch(() => ({}))) as {
    latex?: string;
    meta?: FileImportSummary['detectedMeta'];
    error?: string;
  };

  if (!response.ok) {
    throw new Error(data.error || `Máy chủ nhận diện trả về lỗi ${response.status}.`);
  }

  if (!data.latex?.trim()) {
    throw new Error('Không trích xuất được mã LaTeX ex_test từ tệp đã tải lên.');
  }

  return {
    available: true,
    latex: data.latex.trim(),
    meta: data.meta,
  };
}

function replaceInlineImagesWithPlaceholders(text: string): {
  masked: string;
  images: string[];
} {
  const images: string[] = [];
  const masked = text.replace(/\\hinh\{data:image\/[^}]+\}/g, (match) => {
    images.push(match);
    return `[[IMG_${images.length}]]`;
  });
  return { masked, images };
}

function restoreImagePlaceholders(text: string, images: string[]): string {
  return text.replace(/\[\[IMG_(\d+)\]\]/g, (full, idxStr: string) => {
    const idx = Number(idxStr) - 1;
    return idx >= 0 && idx < images.length ? images[idx] : full;
  });
}

export async function extractUploadedExamFile(
  file: File,
  onProgress?: (progress: WordPipelineProgress) => void,
): Promise<FileImportSummary> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.doc')) {
    throw new Error(
      'Định dạng .doc cũ chưa được hỗ trợ trực tiếp. Hãy mở file trong Word và lưu lại dưới dạng .docx (Word Document) hoặc xuất .pdf rồi tải lên lại.',
    );
  }

  const isImage = /\.(png|jpe?g|webp)$/i.test(lower);
  const fileType: FileImportSummary['fileType'] = lower.endsWith('.tex')
    ? 'tex'
    : lower.endsWith('.docx')
      ? 'docx'
      : lower.endsWith('.pdf') || isImage
        ? 'pdf'
        : 'txt';

  let rawText = '';
  let extractedImages = 0;
  let extractedTables = 0;
  let wordMeta: FileImportSummary['detectedMeta'] = undefined;
  const notes: string[] = [];

  // Path A: PDF or Exam Image -> Multimodal Gemini 4 Hydrogen -> exact Vietnamese ex_test LaTeX
  if (lower.endsWith('.pdf') || isImage) {
    const arrayBuffer = await file.arrayBuffer();
    const mimeType = lower.endsWith('.pdf')
      ? 'application/pdf'
      : file.type || (lower.endsWith('.png') ? 'image/png' : lower.endsWith('.webp') ? 'image/webp' : 'image/jpeg');
    const dataBase64 = await arrayBufferToBase64(arrayBuffer);

    const aiResult = await callServerConvertExTest({
      mode: lower.endsWith('.pdf') ? 'pdf' : 'image',
      mimeType,
      dataBase64,
      fileName: file.name,
    });

    if (aiResult.available) {
      const formattedLatex = formatExamToExTestLatex(aiResult.latex);
      const verified = parsePlainTextExam(formattedLatex);
      return {
        fileName: file.name,
        fileType: 'pdf',
        latex: formattedLatex,
        questionCount: verified.questionCount,
        detectedAnswerCount: verified.detectedAnswerCount,
        extractedImages: 0,
        extractedTables: (formattedLatex.match(/\\begin\{tabular\}/g) || []).length,
        notes: [
          `Nhận diện thị giác độ chính xác cao (${lower.endsWith('.pdf') ? 'PDF' : 'Ảnh đề'}) → LaTeX gói ex_test (${verified.questionCount} câu) → Đưa vào giao diện đề.`,
        ],
        convertedToExTest: true,
        detectedMeta: aiResult.meta && Object.keys(aiResult.meta).length > 0 ? aiResult.meta : undefined,
      };
    }

    // Fallback when hosted on static-only environment without backend API
    if (isImage) {
      throw new Error(
        'Môi trường tĩnh hiện tại chưa có máy chủ nhận diện ảnh. Hãy chạy trên ứng dụng đầy đủ hoặc dùng tệp Word (.docx) / LaTeX (.tex).',
      );
    }

    const pdfjsLib = await waitForPdfJs();
    if (!pdfjsLib) {
      throw new Error('Trình đọc PDF chưa tải xong. Hãy đợi vài giây hoặc dùng tệp .docx / .tex.');
    }
    if (pdfjsLib.GlobalWorkerOptions) {
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }
    const doc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();

      const visualLines: Array<{ y: number; items: Array<{ x: number; str: string; w: number }> }> = [];
      for (const rawItem of content.items) {
        const str = rawItem.str ?? '';
        if (!str) continue;
        const x = rawItem.transform?.[4] ?? 0;
        const y = rawItem.transform?.[5] ?? 0;
        const w = rawItem.width ?? 0;
        let lineGroup = visualLines.find((l) => Math.abs(l.y - y) <= 3.5);
        if (!lineGroup) {
          lineGroup = { y, items: [] };
          visualLines.push(lineGroup);
        }
        lineGroup.items.push({ x, str, w });
      }

      visualLines.sort((a, b) => b.y - a.y);
      const pageLines = visualLines.map((line) => {
        line.items.sort((a, b) => a.x - b.x);
        let built = '';
        for (let i = 0; i < line.items.length; i++) {
          const cur = line.items[i];
          if (i > 0) {
            const prev = line.items[i - 1];
            const gap = cur.x - (prev.x + prev.w);
            if (gap > 14) {
              built += '   ';
            } else if (gap > 1.5 && !built.endsWith(' ') && !cur.str.startsWith(' ')) {
              built += ' ';
            }
          }
          built += cur.str;
        }
        return built.trim();
      });

      rawText += pageLines.filter(Boolean).join('\n') + '\n';
    }

    if (!rawText.trim()) {
      throw new Error(
        'Tệp PDF này là file ảnh scan (không có lớp văn bản). Hãy chạy máy chủ nhận diện AI hoặc tải tệp .docx / .tex.',
      );
    }
    notes.push('Đang dùng chế độ đọc PDF cục bộ — hãy rà soát kỹ công thức tại tab Kiểm duyệt đề.');
  } else if (fileType === 'docx') {
    onProgress?.({
      step: 1,
      label: 'Bước 1/4: Đang đọc file Word và tách riêng từng câu hỏi độc lập...',
    });
    const arrayBuffer = await file.arrayBuffer();
    let preSplitQuestions: import('../types/exam').WordRawQuestion[] = [];
    let imagesById: Record<string, string> = {};

    try {
      const docxRes = await parseDocxExam(arrayBuffer);
      rawText = docxRes.text;
      preSplitQuestions = docxRes.rawQuestions;
      imagesById = docxRes.imagesById;
      extractedImages = docxRes.imageCount;
      extractedTables = docxRes.tableCount;
      wordMeta = Object.keys(docxRes.detectedMeta).length > 0 ? docxRes.detectedMeta : undefined;
      notes.push(...docxRes.notes);
    } catch {
      const res = await mammoth.convertToHtml({ arrayBuffer });
      const converted = convertDocxHtmlToStructuredText(res.value);
      rawText = converted.text;
      extractedImages = converted.imageCount;
      extractedTables = converted.tableCount;
      const { masked, images } = replaceInlineImagesWithPlaceholders(rawText);
      images.forEach((hinhToken, i) => {
        const urlMatch = hinhToken.match(/^\\hinh\{([\s\S]+)\}$/);
        if (urlMatch) imagesById[`IMG_${i + 1}`] = urlMatch[1];
      });
      preSplitQuestions = splitWordTextIntoRawQuestions(masked);
      if (extractedImages > 0) {
        notes.push(`Đã giữ nguyên ${extractedImages} hình ảnh nhúng từ file Word.`);
      }
      if (extractedTables > 0) {
        notes.push(`Đã chuyển đổi ${extractedTables} bảng biểu sang định dạng bảng LaTeX.`);
      }
    }

    // NEW PIPELINE: Split into individual questions FIRST -> analyze stem/options/figures per question -> audit completeness -> auto re-scan incomplete questions!
    if (preSplitQuestions.length > 0) {
      const pipelineRes = await runPerQuestionWordPipeline(
        preSplitQuestions,
        imagesById,
        file.name,
        onProgress,
      );
      const verified = parsePlainTextExam(pipelineRes.latex);
      const detectedAnswerCount = pipelineRes.analyzed.filter(
        (q) =>
          (q.type === 'mc' && q.trueIndices.length === 1) ||
          (q.type === 'tf' && q.trueIndices.length > 0) ||
          (q.type === 'sa' && Boolean(q.shortAnswer.trim())),
      ).length;

      return {
        fileName: file.name,
        fileType: 'docx',
        latex: pipelineRes.latex,
        questionCount: pipelineRes.analyzed.length || verified.questionCount,
        detectedAnswerCount: Math.max(detectedAnswerCount, verified.detectedAnswerCount),
        extractedImages,
        extractedTables: Math.max(
          extractedTables,
          (pipelineRes.latex.match(/\\begin\{tabular\}/g) || []).length,
        ),
        notes: [
          ...notes,
          ...pipelineRes.notes,
        ],
        convertedToExTest: true,
        autoRescannedCount: pipelineRes.autoRescannedCount,
        wordContext: {
          fileName: file.name,
          questions: preSplitQuestions,
          imagesById,
        },
        detectedMeta: wordMeta,
      };
    }

    // Fallback when Word file didn't have standard question headings: full-document AI extraction
    const { masked, images } = replaceInlineImagesWithPlaceholders(rawText);
    const aiWord = await callServerConvertExTest({
      mode: 'word_text',
      structuredText: masked,
      fileName: file.name,
    });

    if (aiWord.available) {
      const restored = restoreImagePlaceholders(aiWord.latex, images);
      const formattedLatex = formatExamToExTestLatex(restored);
      const verified = parsePlainTextExam(formattedLatex);
      if (verified.questionCount > 0) {
        const mergedWordMeta = { ...wordMeta, ...(aiWord.meta || {}) };
        return {
          fileName: file.name,
          fileType: 'docx',
          latex: formattedLatex,
          questionCount: verified.questionCount,
          detectedAnswerCount: verified.detectedAnswerCount,
          extractedImages,
          extractedTables: Math.max(
            extractedTables,
            (formattedLatex.match(/\\begin\{tabular\}/g) || []).length,
          ),
          notes: [
            `Quy trình chuẩn: Word (.docx) → Chuẩn hóa công thức & cấu trúc LaTeX gói ex_test (${verified.questionCount} câu) → Đưa vào giao diện đề.`,
            ...notes,
          ],
          convertedToExTest: true,
          detectedMeta: Object.keys(mergedWordMeta).length > 0 ? mergedWordMeta : undefined,
        };
      }
    }
  } else {
    rawText = await file.text();
  }

  const parsed = parsePlainTextExam(rawText);
  const texMeta = extractLatexMetadata(rawText);
  const textHeaderMeta = extractWordHeaderMetadata(rawText);
  const mergedMeta = { ...textHeaderMeta, ...wordMeta, ...texMeta };

  // Convert Word / PDF / plain text exams into clean idiomatic Vietnamese `ex_test` LaTeX
  const shouldFormatExTest =
    parsed.questionCount > 0 && (fileType === 'docx' || fileType === 'pdf' || fileType === 'txt');
  const finalLatex = shouldFormatExTest ? formatExamToExTestLatex(parsed.latex) : parsed.latex;

  if (shouldFormatExTest) {
    notes.unshift(
      `Quy trình tự động: ${fileType === 'docx' ? 'Word (.docx)' : fileType === 'pdf' ? 'PDF (.pdf)' : 'Văn bản'} → LaTeX gói ex_test (${parsed.questionCount} câu) → Đưa vào giao diện đề.`,
    );
  }

  return {
    fileName: file.name,
    fileType,
    latex: finalLatex,
    questionCount: parsed.questionCount,
    detectedAnswerCount: parsed.detectedAnswerCount,
    extractedImages,
    extractedTables,
    notes: [...notes, ...parsed.notes],
    convertedToExTest: shouldFormatExTest,
    detectedMeta: Object.keys(mergedMeta).length > 0 ? mergedMeta : undefined,
  };
}

export async function importWordAnswerKeyFile(
  file: File,
  currentLatex: string,
): Promise<{
  fileName: string;
  latex: string;
  appliedMc: number;
  appliedTf: number;
  appliedSa: number;
  totalApplied: number;
  totalParsedKeys: number;
  notes: string[];
}> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.doc')) {
    throw new Error(
      'Định dạng .doc cũ chưa được hỗ trợ trực tiếp. Hãy mở file đáp án trong Word và lưu lại dưới dạng .docx hoặc .pdf rồi tải lên lại.',
    );
  }

  const isDocx = lower.endsWith('.docx');
  const isPdf = lower.endsWith('.pdf');
  const isImg = /\.(png|jpe?g|webp)$/i.test(lower);

  if (!isDocx && !isPdf && !isImg) {
    throw new Error('Vui lòng chọn tệp đáp án định dạng Word (.docx), PDF (.pdf) hoặc ảnh (.png/.jpg).');
  }

  const arrayBuffer = await file.arrayBuffer();
  let keys: Awaited<ReturnType<typeof parseDocxAnswerKey>> | null = null;

  // 1. Try fast deterministic OOXML parser first for .docx
  if (isDocx) {
    try {
      const parsedDocxKeys = await parseDocxAnswerKey(arrayBuffer);
      if (parsedDocxKeys.totalKeys > 0) {
        keys = parsedDocxKeys;
      }
    } catch {
      // Fall through to server AI extractor
    }
  }

  // 2. For PDF / Image (or fallback for complex Word answer key), use server-side Gemini multimodal extractor
  if (!keys || keys.totalKeys === 0) {
    const bodyPayload: Record<string, string> = { fileName: file.name };
    if (isPdf || isImg) {
      bodyPayload.mimeType = isPdf
        ? 'application/pdf'
        : file.type || (lower.endsWith('.png') ? 'image/png' : 'image/jpeg');
      bodyPayload.dataBase64 = await arrayBufferToBase64(arrayBuffer);
    } else {
      const docxText = await parseDocxExam(arrayBuffer);
      bodyPayload.structuredText = docxText.text;
    }

    const response = await fetch('/api/extract-answer-key', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
    });

    if (response.status === 404) {
      throw new Error(
        'Môi trường hiện tại không hỗ trợ đọc đáp án PDF/ảnh trực tiếp. Hãy dùng tệp đáp án Word (.docx).',
      );
    }

    const data = (await response.json().catch(() => ({}))) as {
      mc?: Array<{ q: number; ans: string }>;
      tf?: Array<{ q: number; ans: string }>;
      sa?: Array<{ q: number; ans: string }>;
      error?: string;
    };

    if (!response.ok) {
      throw new Error(data.error || 'Không trích xuất được bảng đáp án từ tệp này.');
    }

    const mc = new Map<number, string>();
    const tf = new Map<number, string>();
    const sa = new Map<number, string>();
    const global = new Map<number, string>();

    for (const item of data.mc || []) {
      const a = String(item.ans || '').trim().toUpperCase();
      if (item.q >= 1 && /^[A-D]$/.test(a)) {
        mc.set(item.q, a);
        global.set(item.q, a);
      }
    }
    for (const item of data.tf || []) {
      const a = String(item.ans || '').trim().toUpperCase().replace(/Đ/g, 'D');
      if (item.q >= 1 && /^[DS]{4}$/.test(a)) {
        tf.set(item.q, a);
      }
    }
    for (const item of data.sa || []) {
      const a = String(item.ans || '').trim();
      if (item.q >= 1 && a) {
        sa.set(item.q, a);
      }
    }

    keys = {
      mc,
      tf,
      sa,
      global,
      totalKeys: mc.size + tf.size + sa.size,
      notes: [
        `Đã đọc bảng đáp án từ "${file.name}" (${mc.size} câu Phần I · ${tf.size} câu Phần II · ${sa.size} câu Phần III).`,
      ],
    };
  }

  if (!keys || keys.totalKeys === 0) {
    throw new Error(
      `Không tìm thấy bảng đáp án hợp lệ trong "${file.name}". Hỗ trợ bảng tô màu Phần I, bảng Đúng/Sai Phần II, bảng ô số Phần III và bảng 2 hàng (Câu / Đáp án).`,
    );
  }

  const applied = applyAnswerKeysToExamLatex(currentLatex, keys);
  return {
    fileName: file.name,
    latex: applied.latex,
    appliedMc: applied.appliedMc,
    appliedTf: applied.appliedTf,
    appliedSa: applied.appliedSa,
    totalApplied: applied.totalApplied,
    totalParsedKeys: keys.totalKeys,
    notes: keys.notes,
  };
}




