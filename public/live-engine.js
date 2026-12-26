/* ===== ..\jc001-f-render\media-motion.js ===== */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.FanyuMediaMotion=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const clamp=value=>Math.max(0,Math.min(1,value));
 // A display window is supplied by the timing owner. Never infer a sung end
 // from glyph widths, animation lengths or the next singer's start.
 function phases(window,settings={}){
  if(window.planVersion!=null&&window.planVersion!==1)throw Error('不支持的歌词时间计划');
  const line=window.line||window.cue,start=window.displayStart??window.start,end=window.displayEnd??window.end;
  const singStart=window.singStart??line?.start,singEnd=window.singEnd??line?.end;
  if(![start,end,singStart,singEnd].every(Number.isFinite)||start<0||end<=start||singStart<start||singEnd<singStart||(end<singEnd&&window.displayEndLimited!==true))throw Error('显示计划必须包含完整演唱区间或明确标注媒体截断');
  const options=settings.renderMotion;
  if(options!=null&&(options.version!==1||!['fade','rise','none'].includes(options.preset)))throw Error('不支持的字幕动画版本或效果');
  const preset=options?.preset||'fade';
  const seconds=(v,fallback)=>Math.min(2,Math.max(0,Number.isFinite(Number(v))?Number(v):fallback));
  const enter=options?options.enter!==false&&preset!=='none':settings.enterEffect!=='none';
  const exit=options?options.exit!==false&&preset!=='none':settings.exitEffect!=='none';
  return {version:1,preset,start,end,singStart,singEnd,displayEndLimited:window.displayEndLimited===true,
   fadeIn:enter?Math.min(seconds(options?.enterSeconds??settings.fadeIn,.3),singStart-start,end-start):0,
   fadeOut:exit?Math.min(seconds(options?.exitSeconds??settings.fadeOut,.3),Math.max(0,end-singEnd)):0};
 }
 function frame(window,settings,time){
  const p=phases(window,settings);if(!Number.isFinite(time))throw Error('媒体时间无效');
  const visible=time>=p.start&&time<p.end,entry=p.fadeIn?clamp((time-p.start)/p.fadeIn):1,exit=p.fadeOut?clamp((p.end-time)/p.fadeOut):1;
  return {...p,visible,alpha:visible?Math.min(entry,exit):0,y:p.preset==='rise'?24*(1-entry)-24*(1-exit):0};
 }
 // These segments are the same piecewise-linear functions as Canvas frame().
 // The ASS owner emits one event per segment, preserving the lyric/sweep data.
 function assSegments(window,settings){
  const p=phases(window,settings),cuts=[p.start,p.start+p.fadeIn,p.end-p.fadeOut,p.end].filter((n,i,a)=>i===0||n!==a[i-1]);
  return cuts.slice(1).map((end,i)=>{const start=cuts[i],a=frame(window,settings,start),b=frame(window,settings,end);return {start,end,alphaFrom:a.alpha,alphaTo:end===p.end&&!p.fadeOut?1:b.alpha,yFrom:a.y,yTo:b.y};}).filter(s=>s.end>s.start);
 }
 function assTags(segment,x,y){
  if(![x,y,segment.start,segment.end,segment.alphaFrom,segment.alphaTo,segment.yFrom,segment.yTo].every(Number.isFinite)||segment.end<=segment.start)throw Error('动画导出参数无效');
  const alpha=v=>Math.round(255*(1-clamp(v))).toString(16).padStart(2,'0'),duration=Math.round((segment.end-segment.start)*1000);
  const position=segment.yFrom===segment.yTo?`\\pos(${x},${y+segment.yFrom})`:`\\move(${x},${y+segment.yFrom},${x},${y+segment.yTo},0,${duration})`;
  return `${position}\\alpha&H${alpha(segment.alphaFrom)}&\\t(0,${duration},\\alpha&H${alpha(segment.alphaTo)}&)`;
 }
 return {phases,frame,assSegments,assTags};
});

/* ===== lyric-motion.js ===== */
"use strict";
var FanyuLyricMotion = (() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  };

  // legacy.js
  var require_legacy = __commonJS({
    "legacy.js"(exports, module) {
      (function(root, factory) {
        const api = factory();
        if (typeof module === "object" && module.exports) module.exports = api;
        else root.FanyuLyricMotion = api;
      })(typeof globalThis !== "undefined" ? globalThis : exports, function() {
        "use strict";
        const ids = Object.freeze(["none", "fade", "rise", "fall", "left", "right", "zoom", "settle", "pop", "tilt-left", "tilt-right", "flip-x", "flip-y", "wipe", "breathe", "swing"]);
        const clamp = (v) => Math.max(0, Math.min(1, v));
        const normalize = (value) => value === "slide" ? "rise" : ids.includes(value) ? value : "fade";
        const seconds = (v) => Math.min(2, Math.max(0, Number.isFinite(Number(v)) ? Number(v) : 0.3));
        function phases(window, settings = {}) {
          var _a, _b, _c, _d, _e, _f, _g;
          if (window.planVersion != null && window.planVersion !== 1) throw Error("\u4E0D\u652F\u6301\u7684\u6B4C\u8BCD\u65F6\u95F4\u8BA1\u5212");
          const line = window.line || window.cue, start = (_b = (_a = window.visibilityStart) != null ? _a : window.displayStart) != null ? _b : window.start, end = (_d = (_c = window.visibilityEnd) != null ? _c : window.displayEnd) != null ? _d : window.end;
          const singStart = (_e = window.singStart) != null ? _e : line == null ? void 0 : line.start, singEnd = (_f = window.singEnd) != null ? _f : line == null ? void 0 : line.end;
          const limited = (_g = window.visibilityEndLimited) != null ? _g : window.displayEndLimited;
          if (![start, end, singStart, singEnd].every(Number.isFinite) || start < 0 || end <= start || singStart < start || singEnd < singStart || end < singEnd && limited !== true) throw Error("\u6B4C\u8BCD\u52A8\u753B\u65F6\u95F4\u7A97\u53E3\u65E0\u6548");
          const enter = normalize(settings.enterEffect), exit = normalize(settings.exitEffect);
          return { start, end, singStart, singEnd, enter, exit, fadeIn: enter === "none" ? 0 : Math.min(seconds(settings.fadeIn), Math.max(0, singStart - start), end - start), fadeOut: exit === "none" ? 0 : Math.min(seconds(settings.fadeOut), Math.max(0, end - singEnd)) };
        }
        const identity = () => ({ alpha: 1, x: 0, y: 0, scaleX: 1, scaleY: 1, angle: 0 });
        function transition(id, p, leaving) {
          const m = identity();
          p = clamp(p);
          if (id === "none" || !leaving && p === 1 || leaving && p === 0) return m;
          const eased = p * p * (3 - 2 * p), rest = leaving ? eased : 1 - eased, visible = leaving ? 1 - p : p;
          m.alpha = visible;
          if (id === "rise") m.y = (leaving ? -42 : 42) * rest;
          else if (id === "fall") m.y = (leaving ? 42 : -42) * rest;
          else if (id === "left") m.x = -84 * rest;
          else if (id === "right") m.x = 84 * rest;
          else if (id === "zoom") m.scaleX = m.scaleY = 1 - 0.18 * rest;
          else if (id === "settle") m.scaleX = m.scaleY = 1 + 0.14 * rest;
          else if (id === "pop") {
            const back = 1 + 2.70158 * (p - 1) ** 3 + 1.70158 * (p - 1) ** 2;
            m.scaleX = m.scaleY = leaving ? 1 + 0.1 * Math.sin(Math.PI * p) - 0.25 * eased : 0.76 + 0.24 * back;
          } else if (id === "tilt-left") {
            m.angle = -0.12 * rest;
            m.x = -22 * rest;
            m.y = 12 * rest;
          } else if (id === "tilt-right") {
            m.angle = 0.12 * rest;
            m.x = 22 * rest;
            m.y = 12 * rest;
          } else if (id === "flip-x") m.scaleY = 1 - 0.85 * rest;
          else if (id === "flip-y") m.scaleX = 1 - 0.85 * rest;
          else if (id === "wipe") {
            m.scaleX = 1 - 0.65 * rest;
            m.x = (leaving ? 70 : -70) * rest;
          } else if (id === "breathe") m.scaleX = m.scaleY = 1 + 0.045 * Math.sin(Math.PI * p);
          else if (id === "swing") {
            m.angle = 0.12 * Math.sin(p * Math.PI * 2) * rest;
            m.x = 14 * Math.sin(p * Math.PI) * rest;
          }
          return m;
        }
        function frame(window, settings = {}, time) {
          if (!Number.isFinite(time)) throw Error("\u5A92\u4F53\u65F6\u95F4\u65E0\u6548");
          const p = phases(window, settings), visible = time >= p.start && time < p.end;
          let m = identity();
          if (p.fadeIn && time < p.start + p.fadeIn) m = transition(p.enter, (time - p.start) / p.fadeIn, false);
          else if (p.fadeOut && time > p.end - p.fadeOut) m = transition(p.exit, (time - (p.end - p.fadeOut)) / p.fadeOut, true);
          return { visible, ...m, alpha: visible ? m.alpha : 0 };
        }
        function apply(ctx, value, x, y) {
          if (![x, y, ...["alpha", "x", "y", "scaleX", "scaleY", "angle"].map((k) => value[k])].every(Number.isFinite)) throw Error("\u6B4C\u8BCD\u52A8\u753B\u53D8\u6362\u65E0\u6548");
          ctx.globalAlpha *= value.alpha;
          if (value.x || value.y || value.angle || value.scaleX !== 1 || value.scaleY !== 1) {
            ctx.translate(x + value.x, y + value.y);
            if (value.angle) ctx.rotate(value.angle);
            if (value.scaleX !== 1 || value.scaleY !== 1) ctx.scale(value.scaleX, value.scaleY);
            ctx.translate(-x, -y);
          }
        }
        function assSegments(window, settings = {}) {
          const p = phases(window, settings), cuts = /* @__PURE__ */ new Set([p.start, p.end]);
          for (const [start, duration] of [[p.start, p.fadeIn], [p.end - p.fadeOut, p.fadeOut]]) if (duration) {
            const n = Math.max(1, Math.ceil(duration * 30));
            for (let i = 0; i <= n; i++) cuts.add(start + duration * i / n);
          }
          const points = [...cuts].sort((a, b) => a - b), result = [];
          for (let i = 1; i < points.length; i++) {
            const start = points[i - 1], end = points[i];
            if (end - start < 1e-8) continue;
            const from = frame(window, settings, start), to = frame(window, settings, end);
            if (end === p.end && !p.fadeOut) to.alpha = 1;
            result.push({ start, end, from, to });
          }
          return result;
        }
        function assTags(segment, x, y) {
          const { from: a, to: b } = segment, duration = Math.round((segment.end - segment.start) * 1e3);
          if (duration < 0 || ![x, y, segment.start, segment.end, ...Object.values(a).filter((v) => typeof v === "number"), ...Object.values(b).filter((v) => typeof v === "number")].every(Number.isFinite)) throw Error("\u6B4C\u8BCD\u52A8\u753B\u5BFC\u51FA\u53D8\u6362\u65E0\u6548");
          const n = (v) => Number(v.toFixed(5)), alpha = (v) => Math.round(255 * (1 - clamp(v))).toString(16).padStart(2, "0");
          const props = (v) => `\\fscx${n(v.scaleX * 100)}\\fscy${n(v.scaleY * 100)}\\frz${n(-v.angle * 180 / Math.PI)}\\alpha&H${alpha(v.alpha)}&`;
          const position = a.x === b.x && a.y === b.y ? `\\pos(${n(x + a.x)},${n(y + a.y)})` : `\\move(${n(x + a.x)},${n(y + a.y)},${n(x + b.x)},${n(y + b.y)},0,${duration})`;
          return `${position}${props(a)}\\t(0,${duration},${props(b)})`;
        }
        return { ids, normalize, phases, frame, apply, assSegments, assTags };
      });
    }
  });

  // timeline.js
  var require_timeline = __commonJS({
    "timeline.js"(exports, module) {
      "use strict";
      var legacy = require_legacy();
      var EFFECTS = Object.freeze([
        "chromatic-split",
        "glitch",
        "cinematic-zoom",
        "ripple-waves",
        "vertopen",
        "fade",
        "hblur",
        "dissolve",
        "pixelize",
        "horzopen",
        "horzclose",
        "vertclose",
        "circleopen",
        "circleclose",
        "slideleft",
        "slideright",
        "slideup",
        "slidedown",
        "smoothleft",
        "smoothright",
        "smoothup",
        "smoothdown",
        "wipeleft",
        "wiperight",
        "wipeup",
        "wipedown",
        "diagtl",
        "diagtr",
        "diagbl",
        "diagbr",
        "none"
      ]);
      var LEGACY_MAP = Object.freeze({
        rise: "smoothup",
        fall: "smoothdown",
        left: "smoothright",
        right: "smoothleft",
        slide: "smoothup",
        zoom: "cinematic-zoom",
        settle: "cinematic-zoom",
        pop: "cinematic-zoom",
        "tilt-left": "chromatic-split",
        "tilt-right": "chromatic-split",
        "flip-x": "vertopen",
        "flip-y": "horzopen",
        wipe: "wiperight",
        breathe: "cinematic-zoom",
        swing: "ripple-waves"
      });
      function normalizeEffect(id) {
        if (EFFECTS.indexOf(id) !== -1) return id;
        return Object.prototype.hasOwnProperty.call(LEGACY_MAP, id) ? LEGACY_MAP[id] : "fade";
      }
      function effectMode(id) {
        return EFFECTS.indexOf(normalizeEffect(id)) === 30 ? -1 : EFFECTS.indexOf(normalizeEffect(id));
      }
      function duration(value, fallback) {
        if (value === void 0) return fallback;
        if (!Number.isFinite(value) || value < 0) throw Error("\u52A8\u6548\u65F6\u957F\u5FC5\u987B\u662F\u975E\u8D1F\u79D2\u6570");
        return value;
      }
      function resolveLyricMotion(t, envelope, options = {}) {
        const start = envelope.appearanceStart, end = envelope.visibleEnd;
        if (![t, start, end].every(Number.isFinite) || start < 0 || end <= start) throw Error("\u6B4C\u8BCD\u5A92\u4F53\u65F6\u95F4\u7A97\u53E3\u65E0\u6548");
        const fadeIn = duration(envelope.fadeInDuration, 0.3), fadeOut = duration(envelope.fadeOutDuration, 0.5);
        const identity = { effectID: "identity", visibility: 0, direction: "entrance" };
        if (t < start || t >= end) return identity;
        if (options.enabled === false) return { ...identity, visibility: 1 };
        const enter = fadeIn ? Math.min(1, (t - start) / fadeIn) : 1;
        const exit = fadeOut ? Math.min(1, (end - t) / fadeOut) : 1;
        if (fadeOut && t >= end - fadeOut) return {
          effectID: normalizeEffect(options.exitEffect === void 0 ? "glitch" : options.exitEffect),
          visibility: Math.min(enter, exit),
          direction: "exit"
        };
        if (fadeIn && t < start + fadeIn) return {
          effectID: normalizeEffect(options.entranceEffect === void 0 ? "ripple-waves" : options.entranceEffect),
          visibility: enter,
          direction: "entrance"
        };
        return { ...identity, visibility: 1 };
      }
      function fromLegacy(window, settings = {}) {
        const p = legacy.phases(window, settings);
        return {
          envelope: { appearanceStart: p.start, visibleEnd: p.end, fadeInDuration: p.fadeIn, fadeOutDuration: p.fadeOut },
          options: { enabled: settings.enabled !== false, entranceEffect: normalizeEffect(p.enter), exitEffect: normalizeEffect(p.exit) }
        };
      }
      module.exports = { EFFECTS, LEGACY_MAP, normalizeEffect, effectMode, resolveLyricMotion, fromLegacy };
    }
  });

  // shaders.js
  var require_shaders = __commonJS({
    "shaders.js"(exports, module) {
      "use strict";
      var vertex = `
attribute vec2 position;
varying vec2 uv;
void main() {
  uv = vec2((position.x+1.0)*0.5, (1.0-position.y)*0.5);
  gl_Position = vec4(position,0.0,1.0);
}`;
      var fragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 uv;
uniform sampler2D lyric;
uniform vec2 size;
uniform float visibility;
uniform int mode;
uniform float direction;
vec4 readAt(vec2 p) {
  vec2 edge = clamp(p+0.5,0.0,1.0)*clamp(size+0.5-p,0.0,1.0);
  return texture2D(lyric,p/size)*edge.x*edge.y;
}
float hash(vec2 cell) { return fract(sin(dot(cell,vec2(12.9898,78.233)))*43758.5453); }
void main() {
  float v = clamp(visibility,0.0,1.0), hidden=1.0-v;
  vec2 point=uv*size, feather=1.0/size;
  vec4 result=readAt(point);
  // Exact endpoints avoid residual feather pixels and make hold lossless.
  if (v <= 0.0) { gl_FragColor=vec4(0.0); return; }
  if (v >= 1.0) { gl_FragColor=result; return; }
  if (mode == 0) {
    vec2 shift=vec2(hidden*size.y*0.22,0.0);
    vec4 l=readAt(point+shift), c=result, r=readAt(point-shift);
    result=vec4(l.r,c.g,r.b,max(l.a,max(c.a,r.a)))*v;
  } else if (mode == 1) {
    float phase=floor(hidden*12.0), band=floor(uv.y*11.0);
    float jump=(hash(vec2(band,phase))-0.5)*size.y*hidden*0.40;
    vec4 a=readAt(point+vec2(jump,0.0)), b=readAt(point-vec2(jump*0.5,0.0));
    result=vec4(a.r,b.g,a.b,max(a.a,b.a))*v;
  } else if (mode == 2) {
    result=readAt(size*0.5+(point-size*0.5)/(1.0+hidden*0.32))*v;
  } else if (mode == 3) {
    float phase=hidden*6.28318530718;
    vec2 wave=vec2(sin(uv.y*18.0+phase),sin(uv.x*18.0+phase));
    result=readAt(point+wave*hidden*size.y*0.13)*v;
  } else if (mode == 4) {
    result*=1.0-smoothstep(v*0.5-feather.y,v*0.5+feather.y,abs(uv.y-0.5));
  } else if (mode == 5 || mode == -1) {
    result*=v;
  } else if (mode == 6) {
    result=vec4(0.0);
    for (int i=-4; i<=4; i++) result+=readAt(point+vec2(float(i)*hidden*size.y*0.28/4.0,0.0))/9.0;
    result*=v;
  } else if (mode == 7) {
    float noise=hash(floor(point/max(1.0,size.y/18.0)));
    result*=smoothstep(noise-0.025,noise+0.025,v);
  } else if (mode == 8) {
    float block=max(1.0,hidden*size.y*0.25);
    result=readAt((floor(point/block)+0.5)*block)*v;
  } else if (mode == 9) {
    result*=1.0-smoothstep(v*0.5-feather.x,v*0.5+feather.x,abs(uv.x-0.5));
  } else if (mode == 10) {
    result*=smoothstep(hidden*0.5-feather.x,hidden*0.5+feather.x,abs(uv.x-0.5));
  } else if (mode == 11) {
    result*=smoothstep(hidden*0.5-feather.y,hidden*0.5+feather.y,abs(uv.y-0.5));
  } else if (mode == 12 || mode == 13) {
    float radial=length((uv-0.5)*1.41421356237);
    float mask=mode==12 ? 1.0-smoothstep(v-feather.y,v+feather.y,radial)
      : smoothstep(hidden-feather.y,hidden+feather.y,radial);
    result*=mask;
  } else if (mode >= 14 && mode <= 21) {
    int index=mode-14;
    if (index>=4) index-=4;
    float movement=mode>=18 ? hidden*hidden*(3.0-2.0*hidden) : hidden;
    vec2 offset=vec2(0.0);
    if (index==0) offset.x=movement*size.x*direction;
    if (index==1) offset.x=-movement*size.x*direction;
    if (index==2) offset.y=movement*size.y*direction;
    if (index==3) offset.y=-movement*size.y*direction;
    result=readAt(point-offset);
    if (mode>=18) result*=v;
  } else if (mode == 22) {
    result*=smoothstep(hidden-feather.x,hidden+feather.x,uv.x);
  } else if (mode == 23) {
    result*=1.0-smoothstep(v-feather.x,v+feather.x,uv.x);
  } else if (mode == 24) {
    result*=smoothstep(hidden-feather.y,hidden+feather.y,uv.y);
  } else if (mode == 25) {
    result*=1.0-smoothstep(v-feather.y,v+feather.y,uv.y);
  } else {
    float diagonal=0.0;
    if (mode==26) diagonal=(uv.x+uv.y)*0.5;
    if (mode==27) diagonal=(1.0-uv.x+uv.y)*0.5;
    if (mode==28) diagonal=(uv.x+1.0-uv.y)*0.5;
    if (mode==29) diagonal=(2.0-uv.x-uv.y)*0.5;
    result*=1.0-smoothstep(v-feather.y,v+feather.y,diagonal);
  }
  gl_FragColor=result;
}`;
      module.exports = { vertex, fragment };
    }
  });

  // renderer.js
  var require_renderer = __commonJS({
    "renderer.js"(exports, module) {
      "use strict";
      var { effectMode, normalizeEffect, resolveLyricMotion } = require_timeline();
      var shaders = require_shaders();
      function makeGL(surface) {
        const gl = surface.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, depth: false, stencil: false });
        if (!gl) return null;
        const compiled = [];
        function compile(type, source) {
          const shader = gl.createShader(type);
          compiled.push(shader);
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
          return shader;
        }
        const program = gl.createProgram();
        let buffer, texture;
        const dispose = () => {
          compiled.forEach((s) => gl.deleteShader(s));
          gl.deleteProgram(program);
          if (buffer) gl.deleteBuffer(buffer);
          if (texture) gl.deleteTexture(texture);
        };
        try {
          gl.attachShader(program, compile(gl.VERTEX_SHADER, shaders.vertex));
          gl.attachShader(program, compile(gl.FRAGMENT_SHADER, shaders.fragment));
          gl.linkProgram(program);
          if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
          gl.useProgram(program);
          buffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
          const position = gl.getAttribLocation(program, "position");
          gl.enableVertexAttribArray(position);
          gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
          texture = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
          gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
          const locations = {};
          ["size", "visibility", "mode", "direction", "lyric"].forEach((name) => {
            locations[name] = gl.getUniformLocation(program, name);
          });
          gl.uniform1i(locations.lyric, 0);
          return { gl, dispose, draw(source, frame) {
            if (source.width > gl.getParameter(gl.MAX_TEXTURE_SIZE) || source.height > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw Error("\u6B4C\u8BCD\u7EB9\u7406\u8D85\u8FC7\u663E\u5361\u5C3A\u5BF8\u9650\u5236");
            if (surface.width !== source.width) surface.width = source.width;
            if (surface.height !== source.height) surface.height = source.height;
            gl.viewport(0, 0, source.width, source.height);
            gl.disable(gl.BLEND);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
            gl.uniform2f(locations.size, source.width, source.height);
            gl.uniform1f(locations.visibility, frame.visibility);
            gl.uniform1i(locations.mode, frame.effectID === "identity" ? -1 : effectMode(frame.effectID));
            gl.uniform1f(locations.direction, frame.direction === "exit" ? -1 : 1);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          } };
        } catch (error) {
          dispose();
          throw error;
        }
      }
      function drawFallback(ctx, source, frame) {
        const w = source.width, h = source.height, v = frame.visibility, hidden = 1 - v;
        const id = frame.effectID === "identity" ? "none" : normalizeEffect(frame.effectID), mode = effectMode(id);
        const dir = frame.direction === "exit" ? -1 : 1;
        if (v <= 0) return id;
        ctx.save();
        let applied = id;
        if (v === 1) ctx.drawImage(source, 0, 0);
        else if (mode >= 14 && mode <= 21) {
          const index = (mode - 14) % 4, movement = mode >= 18 ? hidden * hidden * (3 - 2 * hidden) : hidden;
          const x = index < 2 ? movement * w * dir * (index === 0 ? 1 : -1) : 0;
          const y = index >= 2 ? movement * h * dir * (index === 2 ? 1 : -1) : 0;
          ctx.globalAlpha = mode >= 18 ? v : 1;
          ctx.drawImage(source, x, y);
        } else if (mode === 2) {
          const scale = 1 + hidden * 0.32;
          ctx.globalAlpha = v;
          ctx.drawImage(source, w * (1 - scale) / 2, h * (1 - scale) / 2, w * scale, h * scale);
        } else if (mode >= 22 && mode <= 25) {
          ctx.drawImage(source, 0, 0);
          ctx.globalCompositeOperation = "destination-in";
          const horizontal = mode < 24, extent = horizontal ? w : h, increasing = mode === 22 || mode === 24;
          const edge = (increasing ? hidden : v) * extent;
          const gradient = horizontal ? ctx.createLinearGradient(edge - 1, 0, edge + 1, 0) : ctx.createLinearGradient(0, edge - 1, 0, edge + 1);
          gradient.addColorStop(0, increasing ? "transparent" : "#fff");
          gradient.addColorStop(1, increasing ? "#fff" : "transparent");
          ctx.fillStyle = gradient;
          ctx.fillRect(0, 0, w, h);
        } else {
          ctx.globalAlpha = v;
          ctx.drawImage(source, 0, 0);
          if (mode !== 5 && mode !== -1) applied = "fade";
        }
        ctx.restore();
        return applied;
      }
      function createRenderer(canvas, options = {}) {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("\u9700\u8981\u53EF\u7528\u7684 Canvas2D \u8F93\u51FA\u753B\u5E03");
        const surface = document.createElement("canvas");
        let pipeline = null, lost = false, disposed = false, reason = "";
        function initialize() {
          try {
            pipeline = makeGL(surface);
            if (!pipeline) reason = "WebGL1 unavailable";
          } catch (e) {
            pipeline = null;
            reason = e.message;
          }
        }
        if (!options.forceCanvas2D) initialize();
        else reason = "Canvas2D requested";
        function onLost(e) {
          e.preventDefault();
          lost = true;
          reason = "WebGL context lost";
        }
        function onRestored() {
          lost = false;
          if (pipeline) pipeline.dispose();
          initialize();
        }
        surface.addEventListener("webglcontextlost", onLost);
        surface.addEventListener("webglcontextrestored", onRestored);
        const api = {
          canvas,
          get backend() {
            return pipeline && !lost ? "webgl1" : "canvas2d";
          },
          get fallbackReason() {
            return reason;
          },
          draw(source, frame) {
            if (disposed) throw Error("\u6E32\u67D3\u5668\u5DF2\u91CA\u653E");
            if (source === canvas) throw Error("\u8F93\u5165\u7EB9\u7406\u548C\u8F93\u51FA\u753B\u5E03\u5FC5\u987B\u5206\u5F00");
            if (!source || !Number.isInteger(source.width) || !Number.isInteger(source.height) || source.width < 1 || source.height < 1) throw Error("\u9700\u8981\u975E\u7A7A\u6574\u53E5\u7EB9\u7406");
            if (!frame || !Number.isFinite(frame.visibility) || ["entrance", "exit"].indexOf(frame.direction) === -1) throw Error("\u52A8\u6548\u5E27\u65E0\u6548");
            const state = { ...frame, visibility: Math.max(0, Math.min(1, frame.visibility)) };
            if (canvas.width !== source.width) canvas.width = source.width;
            if (canvas.height !== source.height) canvas.height = source.height;
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = "source-over";
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            let appliedEffect = state.effectID;
            try {
              if (pipeline && !lost) {
                pipeline.draw(source, state);
                ctx.drawImage(surface, 0, 0);
              } else appliedEffect = drawFallback(ctx, source, state);
            } finally {
              ctx.restore();
            }
            return { backend: api.backend, effectID: state.effectID, appliedEffect };
          },
          renderAt(source, t, envelope, settings) {
            const frame = resolveLyricMotion(t, envelope, settings);
            api.draw(source, frame);
            return frame;
          },
          dispose() {
            surface.removeEventListener("webglcontextlost", onLost);
            surface.removeEventListener("webglcontextrestored", onRestored);
            if (pipeline) {
              pipeline.dispose();
              const ext = pipeline.gl.getExtension("WEBGL_lose_context");
              if (ext) ext.loseContext();
            }
            disposed = true;
          }
        };
        return api;
      }
      module.exports = { createRenderer };
    }
  });

  // texture.js
  var require_texture = __commonJS({
    "texture.js"(exports, module) {
      "use strict";
      function createLyricTexture(text, options = {}) {
        const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
        const size = options.fontSize === void 0 ? 95 : options.fontSize;
        if (!Number.isFinite(size) || size <= 0 || size > 512) throw Error("\u5B57\u53F7\u5FC5\u987B\u5728 0 \u5230 512 \u4E4B\u95F4");
        const font = "700 " + size + "px " + (options.fontFamily || 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif');
        ctx.font = font;
        const width = ctx.measureText(String(text)).width, pad = Math.ceil(size * 0.35 + 12);
        canvas.width = Math.ceil(width + pad * 2);
        canvas.height = Math.ceil(size * 1.6 + pad * 2);
        ctx.font = font;
        ctx.textBaseline = "middle";
        ctx.lineJoin = "round";
        const outlineWidth = options.outlineWidth === void 0 ? 3 : options.outlineWidth;
        if (!Number.isFinite(outlineWidth) || outlineWidth < 0 || outlineWidth > 32) throw Error("\u63CF\u8FB9\u5BBD\u5EA6\u65E0\u6548");
        ctx.strokeStyle = options.outline || "#171325";
        if (outlineWidth > 0) ctx.lineWidth = outlineWidth * 2;
        const y = canvas.height / 2;
        if (options.shadow !== false) {
          ctx.shadowColor = "rgba(0,0,0,0.55)";
          ctx.shadowBlur = 6;
          ctx.shadowOffsetY = 3;
        }
        if (outlineWidth > 0) ctx.strokeText(String(text), pad, y);
        ctx.fillStyle = options.fill || "#fff";
        ctx.fillText(String(text), pad, y);
        ctx.shadowColor = "transparent";
        const progress = options.sweepProgress === void 0 ? 0 : options.sweepProgress;
        if (!Number.isFinite(progress)) throw Error("\u626B\u8272\u8FDB\u5EA6\u65E0\u6548");
        if (progress > 0) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(pad, 0, width * Math.min(1, progress), canvas.height);
          ctx.clip();
          ctx.fillStyle = options.sweepColor || "#55d7ff";
          ctx.fillText(String(text), pad, y);
          ctx.restore();
        }
        return canvas;
      }
      module.exports = { createLyricTexture };
    }
  });

  // index.js
  var require_t1_lyric_fx = __commonJS({
    "index.js"(exports, module) {
      module.exports = Object.assign({}, require_legacy(), require_timeline(), require_renderer(), require_texture());
    }
  });
  return require_t1_lyric_fx();
})();

if (typeof module === "object" && module.exports) module.exports = FanyuLyricMotion;

/* ===== sentence-display-split.js ===== */
"use strict";
(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FanyuSentenceDisplaySplit = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  const MAX_HAN = 14;
  const MIN_HAN = 4;
  const MIN_PIECE_SECONDS = 1.2;
  const CLAUSE_START = ["伫立", "就像", "潇洒", "孤独", "聪明", "是否", "永远", "不要", "不能", "不会", "可以", "想要", "记得", "忘了", "总不", "早谢", "像那", "遮住", "诉说", "曾经", "如果", "因为", "所以", "但是", "可是", "然后", "只是", "就算", "哪怕", "当你", "当我", "我们", "还有", "其实", "不过", "直到", "原来"];
  function hanCount(text) {
    return (String(text || "").match(new RegExp("\\p{Script=Han}", "gu")) || []).length;
  }
  function hasLatin(t) {
    return /[A-Za-z]/.test(t);
  }
  function width(t) {
    const text = String(t || "");
    let extra = 0;
    for (const char of text) {
      if (/\s/u.test(char)) continue;
      if (!/\p{Script=Han}/u.test(char)) extra++;
    }
    return hanCount(text) + 0.55 * extra;
  }
  function okPieces(pieces) {
    return pieces.every((piece) => piece.end - piece.start >= MIN_PIECE_SECONDS);
  }
  function proportional(parts, start, end) {
    const weights = parts.map((part) => Math.max(1, hanCount(part) || [...part].length));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let at = start;
    return parts.map((text, index) => {
      const next = index === parts.length - 1 ? end : at + (end - start) * (weights[index] / total);
      const row = { text, start: at, end: next };
      at = next;
      return row;
    });
  }
  function splitBySpaces(text, start, end) {
    const parts = String(text).split(/\s+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length < 2) return null;
    if (!parts.every((part) => hanCount(part) >= MIN_HAN || [...part].length >= MIN_HAN)) return null;
    return proportional(parts, start, end);
  }
  function splitLatinAware(text, start, end, maxHan) {
    const whole = [{ text, start, end }];
    if (width(text) <= maxHan) return whole;
    const tokens = text.trim().split(/\s+/);
    if (tokens.length < 2) return whole;
    const isHan = (token) => hanCount(token) > 0;
    const latinRunWidth = (boundary) => {
      let left = boundary - 1;
      let right = boundary;
      while (left >= 0 && !isHan(tokens[left])) left--;
      while (right < tokens.length && !isHan(tokens[right])) right++;
      return width(tokens.slice(left + 1, right).join(" "));
    };
    let bestBoundary = -1;
    let bestScore = -Infinity;
    for (let b = 1; b < tokens.length; b++) {
      const leftText = tokens.slice(0, b).join(" ");
      const rightText = tokens.slice(b).join(" ");
      const leftWidth = width(leftText);
      const rightWidth = width(rightText);
      if (leftWidth < 3 || rightWidth < 3) continue;
      const a = tokens[b - 1];
      const c = tokens[b];
      const aHan = isHan(a);
      const cHan = isHan(c);
      let score = -Math.abs(leftWidth - rightWidth);
      if (aHan && !cHan) score += 40;
      if (aHan && cHan) score += 25;
      if (!aHan && cHan) {
        let count = 0;
        for (let i = b - 1; i >= 0 && !isHan(tokens[i]); i--) count++;
        if (count >= 3) score += 20;
      }
      if (!aHan && !cHan) {
        score += latinRunWidth(b) > maxHan ? -50 : -1000;
      }
      const pieces = proportional([leftText, rightText], start, end);
      if (!okPieces(pieces)) continue;
      if (score > bestScore) {
        bestScore = score;
        bestBoundary = b;
      }
    }
    if (bestBoundary < 0 || bestScore <= -1000) return whole;
    const left = tokens.slice(0, bestBoundary).join(" ");
    const right = tokens.slice(bestBoundary).join(" ");
    const pieces = proportional([left, right], start, end);
    return pieces.flatMap((piece) => splitOne(piece.text, piece.start, piece.end, maxHan));
  }
  function splitOne(text, start, end, maxHan = MAX_HAN) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [{ text, start, end }];
    if (hasLatin(text)) return splitLatinAware(text, start, end, maxHan);
    const spaced = splitBySpaces(text, start, end);
    if (spaced && okPieces(spaced)) {
      return spaced.flatMap((part) => splitOne(part.text, part.start, part.end, maxHan));
    }
    if (hanCount(text) <= maxHan) return [{ text, start, end }];
    let best = -1, bestScore = -Infinity;
    for (const token of CLAUSE_START) {
      let index = text.indexOf(token, MIN_HAN);
      while (index > 0) {
        const left2 = hanCount(text.slice(0, index));
        const right2 = hanCount(text.slice(index));
        if (left2 >= MIN_HAN && right2 >= MIN_HAN && left2 <= maxHan) {
          const score = 1e3 - Math.abs(left2 - right2) + (left2 >= 6 && left2 <= 10 ? 80 : 0) + (token.length >= 2 ? 20 : 0);
          if (score > bestScore) {
            bestScore = score;
            best = index;
          }
        }
        index = text.indexOf(token, index + 1);
      }
    }
    if (best >= 0) {
      // A Chinese sentence may reach its width limit inside an English word.
      const latin = /[\p{Script=Latin}\p{N}\p{M}'’‑-]/u;
      while (best > 0 && best < text.length && latin.test(text[best - 1]) && latin.test(text[best])) best++;
      const left = text.slice(0, best);
      const right = text.slice(best);
      if (left && right) {
        const pieces = proportional([left, right], start, end);
        if (okPieces(pieces)) {
          return pieces.flatMap((part) => splitOne(part.text, part.start, part.end, maxHan));
        }
      }
    }
    let bestCut = -1;
    let bestFallbackScore = -Infinity;
    for (let i = 1; i < text.length; i++) {
      const leftText = text.slice(0, i);
      const rightText = text.slice(i);
      const left = hanCount(leftText);
      const right = hanCount(rightText);
      if (
        left >= MIN_HAN &&
        right >= MIN_HAN &&
        left <= maxHan &&
        (
          '的了着过吧呢吗啊呀啦么'.includes(text[i - 1]) ||
          '我你他她它'.includes(text[i]) ||
          CLAUSE_START.includes(text.slice(i, i + 2))
        )
      ) {
        let score = -Math.abs(left - right);
        if ('了着过吧呢吗'.includes(text[i - 1])) score += 15;
        if ('我你他她它'.includes(text[i])) score += 10;
        const pieces = proportional([leftText, rightText], start, end);
        if (!okPieces(pieces)) continue;
        if (score > bestFallbackScore) {
          bestFallbackScore = score;
          bestCut = i;
        }
      }
    }
    if (bestCut >= 0) {
      const pieces = proportional([text.slice(0, bestCut), text.slice(bestCut)], start, end);
      return pieces.flatMap((part) => splitOne(part.text, part.start, part.end, maxHan));
    }
    return [{ text, start, end }];
  }

  function hasLiveWords(line) {
    return !!line && Array.isArray(line.words) && line.words.length > 0;
  }

  function canMergeLines(earlier, later, maxHan, maxGap) {
    if (!earlier || !later || typeof earlier.text !== "string" || typeof later.text !== "string") return false;
    if (!Number.isFinite(earlier.start) || !Number.isFinite(earlier.end) || !Number.isFinite(later.start) || !Number.isFinite(later.end)) return false;
    if (earlier.liveVisibility === "hide" || later.liveVisibility === "hide") return false;
    const gap = later.start - earlier.end;
    if (!(gap >= 0 && gap <= maxGap)) return false;
    if (width(earlier.text + " " + later.text) > maxHan) return false;
    const earlierHasWords = hasLiveWords(earlier);
    const laterHasWords = hasLiveWords(later);
    return (earlierHasWords && laterHasWords) || (!earlierHasWords && !laterHasWords);
  }

  function mergeShortWords(earlierWords, laterWords, mergedText) {
    const trimSide = (list) => {
      const out = list.map((w) => ({ ...w }));
      while (out.length && /^\s+$/.test(out[0].text)) out.shift();
      if (out.length) out[0].text = out[0].text.replace(/^\s+/, "");
      while (out.length && /^\s+$/.test(out[out.length - 1].text)) out.pop();
      if (out.length) out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, "");
      return out.filter((w) => w.text.length > 0);
    };
    const left = trimSide(earlierWords);
    const right = trimSide(laterWords);
    if (!left.length || !right.length) return void 0;
    left[left.length - 1].text = left[left.length - 1].text + " ";
    const combined = [...left, ...right];
    return combined.map((w) => w.text).join("") === mergedText ? combined : void 0;
  }

  function mergedShortLine(earlier, later) {
    const bothHaveWords = hasLiveWords(earlier) && hasLiveWords(later);
    const mergedText = earlier.text.trim() + " " + later.text.trim();
    const mergedWords = bothHaveWords ? mergeShortWords(earlier.words, later.words, mergedText) : void 0;
    const out = {
      ...earlier,
      text: mergedText,
      start: earlier.start,
      end: later.end,
      mergedSourceTexts: [earlier.text, later.text],
      segmentationSource: "short-line-merge"
    };
    if (mergedWords) out.words = mergedWords;
    else delete out.words;
    return out;
  }

  function mergeShortLines(lines, { minSeconds = MIN_PIECE_SECONDS, maxHan = MAX_HAN, maxGap = 1.0 } = {}) {
    if (!Array.isArray(lines)) return [];
    const out = [];
    const mergedFlags = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const short = line && typeof line === "object" && typeof line.text === "string" && Number.isFinite(line.start) && Number.isFinite(line.end) && line.end - line.start < minSeconds;
      if (!short) {
        out.push(line);
        mergedFlags.push(false);
        continue;
      }
      const next = i + 1 < lines.length ? lines[i + 1] : void 0;
      if (next !== undefined && canMergeLines(line, next, maxHan, maxGap)) {
        out.push(mergedShortLine(line, next));
        mergedFlags.push(true);
        i++;
        continue;
      }
      const prevIndex = out.length - 1;
      if (prevIndex >= 0 && !mergedFlags[prevIndex] && canMergeLines(out[prevIndex], line, maxHan, maxGap)) {
        out[prevIndex] = mergedShortLine(out[prevIndex], line);
        mergedFlags[prevIndex] = true;
        continue;
      }
      out.push(line);
      mergedFlags.push(false);
    }
    return out;
  }

  const MIN_WORD_PIECE_SECONDS = 0.7;
  const SILENCE_SPLIT_GAP = 0.35;

  function trimGroupWords(group, expectedText) {
    const out = group.map((meta) => ({ ...meta.word }));
    while (out.length && /^\s+$/.test(out[0].text)) out.shift();
    if (out.length) out[0].text = out[0].text.replace(/^\s+/, "");
    while (out.length && /^\s+$/.test(out[out.length - 1].text)) out.pop();
    if (out.length) out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, "");
    const cleaned = out.filter((w) => w.text.length > 0);
    return cleaned.length && cleaned.map((w) => w.text).join("") === expectedText ? cleaned : void 0;
  }

  function findSilenceBoundaries(line, metas, maxHan) {
    const gaps = [];
    for (let i = 0; i < metas.length - 1; i++) {
      const gap = metas[i + 1].word.start - metas[i].word.end;
      if (Number.isFinite(gap) && gap >= SILENCE_SPLIT_GAP) gaps.push(i);
    }
    if (!gaps.length) return [];
    const chosen = [];
    let segStart = 0;
    for (let g = 0; g < gaps.length; g++) {
      const idx = gaps[g];
      const leftText = line.text.slice(metas[segStart].pos, metas[idx].end).trim();
      const rightText = line.text.slice(metas[idx + 1].pos, metas[metas.length - 1].end).trim();
      const leftDur = metas[idx].word.end - (segStart === 0 ? line.start : metas[segStart].word.start);
      const rightDur = line.end - metas[idx + 1].word.start;
      const gapSec = metas[idx + 1].word.start - metas[idx].word.end;
      const mustSplitLongPause = gapSec >= 0.8 && width(leftText) >= 2 && width(rightText) >= 2;
      const nextBoundary = g + 1 < gaps.length ? gaps[g + 1] : metas.length - 1;
      const extendedWidth = width(line.text.slice(metas[segStart].pos, metas[nextBoundary].end).trim());
      if (leftDur >= MIN_WORD_PIECE_SECONDS && rightDur >= MIN_WORD_PIECE_SECONDS && (mustSplitLongPause || extendedWidth > maxHan || width(leftText) >= maxHan * 0.65)) {
        chosen.push(idx);
        segStart = idx + 1;
      }
    }
    return chosen;
  }

  function splitWordsLine(line, maxHan = MAX_HAN) {
    if (!line || typeof line.text !== "string") return [line];
    const hasLongSilenceCandidate = Number.isFinite(line.start) && Number.isFinite(line.end) && (line.end - line.start) >= 5.0;
    if (width(line.text) <= maxHan && !hasLongSilenceCandidate) return [line];

    const metas = [];
    let cursor = 0;
    for (const word of (Array.isArray(line.words) ? line.words : [])) {
      const wordText = word && word.text;
      if (typeof wordText !== "string" || wordText.length === 0) return [line];
      const pos = line.text.indexOf(wordText, cursor);
      if (pos < 0) return [line];
      metas.push({ word, pos, end: pos + wordText.length });
      cursor = pos + wordText.length;
    }
    if (!metas.length) return [line];

    // Prefer genuine inter-word silence pauses first (ideal for DJ medleys without punctuation).
    let snapped = findSilenceBoundaries(line, metas, maxHan);
    if (!snapped.length) {
      if (width(line.text) <= maxHan) return [line];
      const pieces = splitOne(line.text.trim(), line.start, line.end, maxHan);
      if (pieces.length === 1) return [line];

      const pieceEnds = [];
      let searchCursor = 0;
      for (const piece of pieces) {
        const text = piece && piece.text;
        if (typeof text !== "string" || text.length === 0) return [line];
        const pos = line.text.indexOf(text, searchCursor);
        if (pos < 0) return [line];
        const end = pos + text.length;
        pieceEnds.push(end);
        searchCursor = end;
      }

      const rawBoundaries = pieceEnds.slice(0, -1);
      const wordEnds = metas.slice(0, -1).map((meta) => meta.end);
      if (!wordEnds.length) return [line];

      snapped = [];
      for (const boundary of rawBoundaries) {
        let best = -1;
        let bestDist = Infinity;
        for (let i = 0; i < wordEnds.length; i++) {
          const dist = Math.abs(wordEnds[i] - boundary);
          if (dist < bestDist) {
            bestDist = dist;
            best = i;
          }
        }
        if (best < 0) return [line];
        snapped.push(best);
      }
    }

    for (let i = 1; i < snapped.length; i++) {
      if (snapped[i] <= snapped[i - 1]) return [line];
    }

    const groups = [];
    let wordStart = 0;
    for (const boundary of snapped) {
      if (boundary < wordStart) return [line];
      const group = metas.slice(wordStart, boundary + 1);
      if (!group.length) return [line];
      groups.push(group);
      wordStart = boundary + 1;
    }
    const lastGroup = metas.slice(wordStart);
    if (!lastGroup.length) return [line];
    groups.push(lastGroup);

    const groupInfos = groups.map((group, index) => {
      const first = group[0];
      const last = group[group.length - 1];
      const text = line.text.slice(first.pos, last.end).trim();
      const start = index === 0 ? line.start : group[0].word.start;
      const nextStart = index === groups.length - 1 ? line.end : groups[index + 1][0].word.start;
      const end = index === groups.length - 1 ? line.end : Math.min(nextStart, Math.max(last.word.end + 0.4, last.word.end));
      const words = trimGroupWords(group, text);
      return { group, text, start, end, words };
    });

    for (let index = 0; index < groupInfos.length; index++) {
      const info = groupInfos[index];
      if (!info.text || !(info.start < info.end)) return [line];
      if (index > 0 && info.start < groupInfos[index - 1].start) return [line];
      if (!(info.end - info.start >= MIN_WORD_PIECE_SECONDS)) return [line];
      for (const meta of info.group) {
        const word = meta.word;
        if (!(word.start >= info.start - 1e-6)) return [line];
        if (!(word.end <= info.end + 1e-6)) return [line];
      }
    }

    const result = [];
    for (const info of groupInfos) {
      const piece = {
        ...line,
        text: info.text,
        start: info.start,
        end: info.end,
        recognizedText: void 0,
        segmentationSource: "sentence-display-split"
      };
      if (info.words) piece.words = info.words;
      else delete piece.words;
      if (width(piece.text) > maxHan && piece.words && piece.words.length > 1 && groupInfos.length > 1) {
        result.push(...splitWordsLine(piece, maxHan));
      } else {
        result.push(piece);
      }
    }
    return result;
  }

  function splitSentenceDisplayLines(lines, { maxHan = MAX_HAN } = {}) {
    if (!Array.isArray(lines)) return lines;
    const lines2 = mergeShortLines(lines, { maxHan });
    const out = [];
    for (const line of lines2) {
      if (!line || typeof line.text !== "string") {
        out.push(line);
        continue;
      }
      const hasWords = Array.isArray(line.words) && line.words.length > 0;
      if (hasWords) {
        out.push(...splitWordsLine(line, maxHan));
        continue;
      }
      const pieces = splitOne(line.text.trim(), line.start, line.end, maxHan);
      if (pieces.length === 1) {
        out.push(line);
        continue;
      }
      for (const piece of pieces) {
        out.push({
          ...line,
          text: piece.text,
          start: piece.start,
          end: piece.end,
          recognizedText: void 0,
          words: void 0,
          segmentationSource: "sentence-display-split"
        });
      }
    }
    return out;
  }

  return { splitSentenceDisplayLines, mergeShortLines, splitOne, MAX_HAN, MIN_PIECE_SECONDS };
});

/* ===== ktv-display207.js ===== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FanyuKtvDisplay = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var NOISE = /[\s\u3000()（）\[\]【】{}｛｝<>《》〈〉「」『』〔〕［］,，.。!！?？:：;；、·…—–\-_'"“”‘’`~@#$%^&*+=|\\\/]/g;
  var CH = '嗯啊哦啦呀诶欸呐哈哼噢喔耶哟哎唉哇嘿呦咿呃喂嗨吔咧哩呵吼嘞';
  var SYL = 'oh+|ah+|uh+|um+|hmm+|yeah+|yeh|ya+|yo|hey|woo+|wu+|wo+|whoa|la|na|da|ha|ho|ooh|mm|eh|ay';
  var ONO = {la:1,na:1,da:1,du:1,wu:1,ba:1,bah:1,bam:1,boom:1,pa:1,pu:1,dum:1,di:1,doo:1,ooh:1,oh:1,ah:1,uh:1,yeah:1,yeh:1,hey:1,yo:1,ha:1,eh:1,mm:1,hmm:1,woo:1,whoa:1,ya:1,ay:1,ho:1,he:1,hu:1,wo:1};
  var reCN = new RegExp('^[' + CH + ']+$');
  var reSYL = new RegExp('^(?:(?:' + SYL + '|[' + CH + ']))+$', 'i');
  var re85 = /^(?:(?:857|八五七)){3,}(?:8|85|八|八五)?$/;
  var LABEL = {intro:1,outro:1,chorus:1,verse:1,bridge:1,hook:1,loop:1,drop:1,instrumental:1,'间奏':1,'前奏':1,'尾奏':1,'伴奏':1,'副歌':1,'合':1,'和声':1};
  var ALLOW = {go:1,come:1,on:1,party:1,people:1,floor:1,boom:1,bow:1,yo:1,hey:1,yeah:1,oh:1,ah:1};
  var DJ_LOOP_WORDS = {
    go:1,come:1,on:1,party:1,people:1,floor:1,boom:1,bow:1,yo:1,hey:1,yeah:1,oh:1,ah:1,uh:1,huh:1,ay:1,ayy:1,
    hands:1,hand:1,up:1,put:1,your:1,everybody:1,everyone:1,make:1,some:1,noise:1,are:1,you:1,ready:1,
    let:1,lets:1,jump:1,bounce:1,drop:1,the:1,da:1,bass:1,beat:1,remix:1,dj:1,mc:1,check:1,it:1,out:1,
    listen:1,feel:1,dance:1,rock:1,house:1,get:1,clap:1,all:1,night:1,long:1,non:1,stop:1,dont:1,here:1,we:1,
    turn:1,baby:1,now:1,move:1,body:1,shake:1,wave:1,scream:1,shout:1,sing:1,with:1,me:1,club:1,music:1,sound:1,
    play:1,back:1,down:1,high:1,higher:1,left:1,right:1,side:1,to:1,in:1,ya:1,cmon:1,pump:1,push:1,throw:1,em:1,
    loud:1,louder:1,faster:1,set:1,one:1,two:1,three:1,four:1,five:1,six:1,seven:1,eight:1,
    woo:1,woah:1,whoa:1,bang:1,pow:1,skrrt:1,brr:1,fire:1,crazy:1,wild:1,yeahs:1,yep:1
  };
  var PAIR = {'(':')','（':'）','[':']','【':'】','{':'}','｛':'｝','<':'>','《':'》','〈':'〉','「':'」','『':'』','〔':'〕','［':'］'};
  var cache = typeof WeakMap === 'function' ? new WeakMap() : null;
  var stat = {total:0,kept:0,trimmed:0,hidden:{annotation:0,filler:0,loop:0}};

  function clean(s) { return String(s).replace(NOISE, ''); }
  function prop(o, k) { return o == null ? void 0 : o[k]; }
  function unwrap(s) {
    s = String(s).trim();
    while (s.length > 1) {
      var a = s.charAt(0), b = s.charAt(s.length - 1);
      if (!PAIR[a] || PAIR[a] !== b) break;
      s = s.slice(1, -1).trim();
    }
    return s;
  }
  function isRepeat(words, phrase) {
    if (words.length < phrase.length * 2 || words.length % phrase.length) return false;
    for (var i = 0; i < words.length; i++) if (words[i] !== phrase[i % phrase.length]) return false;
    return true;
  }

  function classifyLine(line) {
    var text = String((line && line.text) || '').trim();
    if (!clean(text)) return 'annotation';
    var u = unwrap(text), low = u.toLowerCase();
    if (LABEL[low] === 1) return 'annotation';
    if (/^(?:loop\s*(?:on|off|\d+\s*beats)|cue|bpm\s*\d+|display_token_too_wide)$/i.test(u)) return 'annotation';
    if (/^(?:作词|作曲|编曲|演唱|字幕)[：:]/.test(text) || /^(?:lyrics\s+by|music\s+by|produced\s+by)\b/i.test(text)) return 'annotation';
    if (text.indexOf('请人工分句') !== -1 || text.indexOf('歌词画面未能更新') !== -1) return 'annotation';
    if (/第\s*\d+\s*句/.test(text) && text.indexOf('请人工分句') !== -1) return 'annotation';
    var f = clean(text).toLowerCase();
    if (f && (reCN.test(f) || reSYL.test(f))) return 'filler';
    var mono = monotoneKind(line);
    if (mono) return mono;
    if (chantKey(line)) return 'loop';
    var compact = f;
    if (compact.length >= 9 && /^[八五七857]+$/.test(compact)) return 'loop';
    if (re85.test(compact)) return 'loop';
    return null;
  }

  function chantKey(line) {
    var text = String((line && line.text) || '');
    var f = clean(text).toLowerCase();
    var words = text.toLowerCase().match(/[a-z]+/g) || [];
    if (!/^[a-z]+$/.test(f)) return null;
    var shortChant = words.length === 2 && ALLOW[words[0]] === 1 && ALLOW[words[1]] === 1 && !/^(?:party|people|floor)$/.test(words[0]) && !/^(?:party|people|floor)$/.test(words[1]);
    var allAllow = words.length >= 3 || shortChant, i;
    for (i = 0; allAllow && i < words.length; i++) {
      if (ALLOW[words[i]] !== 1) allAllow = false;
    }
    if (allAllow || isRepeat(words, ['come','on']) || isRepeat(words, ['everybody','in','the','club']) || isRepeat(words, ['party','people','on','the','floor'])) return words.join(' ');
    return null;
  }

  function monotoneKind(line) {
    var text = String((line && line.text) || '');
    var f = clean(text).toLowerCase();
    var words = text.toLowerCase().match(/[a-z]+/g) || [];
    if (!/^[a-z]+$/.test(f) || words.length < 2) return null;
    var i, w, simple, allOno = true;
    for (i = 0; i < words.length; i++) {
      w = words[i];
      simple = ONO[w] === 1 || w.length === 1;
      if ((w === 'a' || w === 'i') && words.length < 3) simple = false;
      if (!simple) { allOno = false; break; }
    }
    if (allOno) return 'filler';
    var counts = {}, distinctReal = 0, maxReal = 0;
    for (i = 0; i < words.length; i++) {
      w = words[i];
      if (ONO[w] === 1 || w.length <= 1) continue;
      if (Object.prototype.hasOwnProperty.call(counts, w)) counts[w]++;
      else { counts[w] = 1; distinctReal++; }
      if (counts[w] > maxReal) maxReal = counts[w];
    }
    if (distinctReal <= 2 && maxReal >= 8) return 'loop';
    return null;
  }

  function extractLatinCore(text) {
    var raw = String(text || '').toLowerCase();
    var matches = raw.match(/[a-z0-9]+(?:'[a-z]+)?/g) || [];
    var words = [], core = [], i, w;
    for (i = 0; i < matches.length; i++) {
      w = matches[i].replace(/'/g, '');
      if (!w) continue;
      words.push(w);
      if (ONO[w] !== 1) core.push(w);
    }
    return { words: words, core: core };
  }

  function hasInlinePhraseRepeat(words) {
    var n = words.length, pLen, i, matches, total;
    if (n < 3) return false;
    for (pLen = 1; pLen <= 4 && pLen * 2 <= n; pLen++) {
      matches = 0;
      total = 0;
      for (i = 0; i + pLen <= n; i += pLen) {
        total++;
        var ok = true, k;
        for (k = 0; k < pLen; k++) {
          if (words[i + k] !== words[k]) { ok = false; break; }
        }
        if (ok) matches++;
      }
      if (matches >= 2 && matches * pLen * 4 >= n * 3) return true;
    }
    return false;
  }

  function dedupConsecutiveWords(words) {
    var out = [], i;
    for (i = 0; i < words.length; i++) {
      if (i === 0 || words[i] !== words[i - 1]) out.push(words[i]);
    }
    return out;
  }

  function isChineseSongDjLoopLine(words, core) {
    var list = core.length ? core : words;
    if (!list.length) return false;
    var i, allDj = true, hasAlpha = false, counts = {}, distinct = 0, maxCount = 0;
    for (i = 0; i < list.length; i++) {
      var w = list[i];
      if (/[a-z]/.test(w)) hasAlpha = true;
      if (DJ_LOOP_WORDS[w] !== 1 && !/^[1-8]$/.test(w)) allDj = false;
      if (Object.prototype.hasOwnProperty.call(counts, w)) counts[w]++;
      else { counts[w] = 1; distinct++; }
      if (counts[w] > maxCount) maxCount = counts[w];
    }
    if (!hasAlpha && list.length >= 2) return true;
    if (allDj && list.length <= 8) return true;
    if (hasInlinePhraseRepeat(list)) return true;
    if (distinct <= 2 && list.length >= 3 && maxCount >= 2) return true;
    return false;
  }

  function classifyLines(lines) {
    if (!Array.isArray(lines)) return [];
    var r = [], keys = [], counts = {}, i, line, k;
    var hanCount = 0;
    for (i = 0; i < lines.length; i++) {
      line = lines[i];
      if (line && typeof line === 'object') {
        r.push(classifyLine(line));
        var hMatches = String(line.text || '').match(/[\u4e00-\u9fff]/g);
        if (hMatches) hanCount += hMatches.length;
      } else {
        r.push(null);
      }
    }
    for (i = 0; i < lines.length; i++) {
      line = lines[i];
      if (r[i] === null && line && typeof line === 'object') k = chantKey(line);
      else k = null;
      keys.push(k);
      if (k) {
        if (Object.prototype.hasOwnProperty.call(counts, k)) counts[k]++;
        else counts[k] = 1;
      }
    }
    for (i = 0; i < lines.length; i++) {
      k = keys[i];
      if (k && (counts[k] >= 3 || keys[i - 1] === k || keys[i + 1] === k)) r[i] = 'loop';
    }
    // 3.0.3: 中文主导歌曲（或含中文段落的串烧）中加强过滤英文 DJ 喊麦与重复 loop，
    // 同时保护纯英文歌曲以及串烧中的完整英文段落（连续 >=4 句、词量丰富、非重复）。
    if (hanCount >= 12) {
      var pureLatin = [], protectedIdx = {}, seg = [];
      function flushSeg() {
        if (seg.length >= 4) {
          var wordSet = {}, lineSet = {}, distinctWords = 0, uniqueLines = 0, sIdx, item, wi;
          for (sIdx = 0; sIdx < seg.length; sIdx++) {
            item = seg[sIdx];
            if (item.norm && !Object.prototype.hasOwnProperty.call(lineSet, item.norm)) {
              lineSet[item.norm] = 1;
              uniqueLines++;
            }
            for (wi = 0; wi < item.core.length; wi++) {
              var cw = item.core[wi];
              if (cw.length >= 2 && !Object.prototype.hasOwnProperty.call(wordSet, cw)) {
                wordSet[cw] = 1;
                distinctWords++;
              }
            }
          }
          var firstLine = lines[seg[0].index], lastLine = lines[seg[seg.length - 1].index];
          var hasTime = firstLine && lastLine && typeof firstLine.start === 'number' && typeof lastLine.end === 'number' && Number.isFinite(firstLine.start) && Number.isFinite(lastLine.end);
          var span = hasTime ? (lastLine.end - firstLine.start) : 999;
          if (distinctWords >= 12 && uniqueLines >= 4 && span >= 15) {
            for (sIdx = 0; sIdx < seg.length; sIdx++) protectedIdx[seg[sIdx].index] = true;
          }
        }
        seg = [];
      }
      var prevLatinLine = null;
      for (i = 0; i < lines.length; i++) {
        line = lines[i];
        var txt = line && typeof line === 'object' ? String(line.text || '').trim() : '';
        var hasHan = /[\u4e00-\u9fff]/.test(txt);
        var compact = clean(txt).toLowerCase();
        var isPureLatin = !hasHan && compact.length > 0 && /^[a-z0-9]+$/.test(compact) && /[a-z0-9]/.test(compact);
        if (!isPureLatin) {
          flushSeg();
          prevLatinLine = null;
          pureLatin.push(null);
          continue;
        }
        if (prevLatinLine && typeof prevLatinLine.end === 'number' && typeof line.start === 'number' &&
            Number.isFinite(prevLatinLine.end) && Number.isFinite(line.start) && (line.start - prevLatinLine.end) >= 4.0) {
          flushSeg();
        }
        var extracted = extractLatinCore(txt);
        var dedup = dedupConsecutiveWords(extracted.core.length ? extracted.core : extracted.words);
        var norm = dedup.join(' ');
        var entry = { index: i, words: extracted.words, core: extracted.core, norm: norm };
        pureLatin.push(entry);
        if (r[i] === null) seg.push(entry);
        prevLatinLine = line;
      }
      flushSeg();

      var normCounts = {};
      for (i = 0; i < lines.length; i++) {
        var pe = pureLatin[i];
        if (!pe || r[i] !== null || protectedIdx[i]) continue;
        if (isChineseSongDjLoopLine(pe.words, pe.core)) {
          r[i] = 'loop';
          continue;
        }
        if (pe.norm && pe.core.length <= 8) {
          normCounts[pe.norm] = (normCounts[pe.norm] || 0) + 1;
        }
      }
      for (i = 0; i < lines.length; i++) {
        var cur = pureLatin[i];
        if (!cur || r[i] !== null || protectedIdx[i] || !cur.norm || cur.core.length > 8) continue;
        var prevNorm = pureLatin[i - 1] && !protectedIdx[i - 1] ? pureLatin[i - 1].norm : null;
        var nextNorm = pureLatin[i + 1] && !protectedIdx[i + 1] ? pureLatin[i + 1].norm : null;
        if ((normCounts[cur.norm] || 0) >= 3 || prevNorm === cur.norm || nextNorm === cur.norm) {
          r[i] = 'loop';
        }
      }
    }
    return r;
  }

  function trimLine(line) {
    if (!line || typeof line !== 'object' || typeof line.text !== 'string' || !/[\u4e00-\u9fff]/.test(line.text)) return line;
    var text = line.text, len = text.length, i, j, k, mask = [], INNER = '啊哦噢喔嗯呃唉哎诶欸';
    for (i = 0; i < len; i++) mask[i] = true;

    i = 0;
    while (i < len) {
      if (INNER.indexOf(text.charAt(i)) < 0) {
        i++;
      } else {
        var s = i;
        while (i < len && INNER.indexOf(text.charAt(i)) >= 0) i++;
        if (i - s >= 2) for (j = s; j < i; j++) mask[j] = false;
      }
    }

    var tokens = [], ws = /\s/;
    i = 0;
    while (i < len) {
      while (i < len && ws.test(text.charAt(i))) i++;
      if (i >= len) break;
      var st = i;
      while (i < len && !ws.test(text.charAt(i))) i++;
      tokens.push({ start: st, end: i, text: text.slice(st, i) });
    }

    function mark(tok, val) {
      for (var q = tok.start; q < tok.end; q++) mask[q] = val;
    }
    function fully(tok) {
      for (var q = tok.start; q < tok.end; q++) if (mask[q]) return false;
      return true;
    }
    function filler(str) {
      return /^(?:oh+|ah+|uh+|o+h+|woo+|whoa|yeah+|yeh|hey|ya+|mm+|hmm+)$/.test(str.replace(/[^A-Za-z]/g, '').toLowerCase());
    }

    for (i = 0; i < tokens.length; i++) {
      var tok = tokens[i], tt = tok.text, all = true;
      for (j = 0; j < tt.length; j++) {
        if (CH.indexOf(tt.charAt(j)) < 0) { all = false; break; }
      }
      if (all) mark(tok, false);
    }

    for (i = 0; i < tokens.length; i++) {
      tok = tokens[i];
      if (filler(tok.text)) { mark(tok, false); continue; }
      if (fully(tok)) continue;
      break;
    }
    for (i = tokens.length - 1; i >= 0; i--) {
      tok = tokens[i];
      if (filler(tok.text)) { mark(tok, false); continue; }
      if (fully(tok)) continue;
      break;
    }

    var s0 = 0;
    while (s0 < len && ws.test(text.charAt(s0))) s0++;
    if (s0 < len) {
      var e0 = s0;
      while (e0 < len && CH.indexOf(text.charAt(e0)) >= 0) e0++;
      var run = text.slice(s0, e0);
      var hasInner = false;
      for (j = 0; j < run.length; j++) {
        if (INNER.indexOf(run.charAt(j)) >= 0) { hasInner = true; break; }
      }
      var hasRight = false;
      for (j = e0; j < len; j++) {
        var rch = text.charAt(j);
        if (rch >= '\u4e00' && rch <= '\u9fff' && CH.indexOf(rch) < 0) { hasRight = true; break; }
      }
      if (run.length >= 2 && (hasInner || run.length >= 3) && hasRight) {
        for (j = s0; j < e0; j++) mask[j] = false;
      }
    }

    var l0 = len - 1;
    while (l0 >= 0 && ws.test(text.charAt(l0))) l0--;
    if (l0 >= 0) {
      var t0 = l0;
      while (t0 >= 0 && CH.indexOf(text.charAt(t0)) >= 0) t0--;
      var start = t0 + 1;
      var trun = text.slice(start, l0 + 1);
      hasInner = false;
      for (j = 0; j < trun.length; j++) {
        if (INNER.indexOf(trun.charAt(j)) >= 0) { hasInner = true; break; }
      }
      var hasLeft = false;
      for (j = 0; j < start; j++) {
        var lch = text.charAt(j);
        if (lch >= '\u4e00' && lch <= '\u9fff' && CH.indexOf(lch) < 0) { hasLeft = true; break; }
      }
      if (trun.length >= 2 && (hasInner || trun.length >= 3) && hasLeft && !(start > 0 && text.charAt(start - 1) === '哗' && /^啦+$/.test(trun))) {
        for (j = start; j <= l0; j++) mask[j] = false;
      }
    }

    var kept = [];
    for (i = 0; i < len; i++) if (mask[i]) kept.push(text.charAt(i));
    var newText = kept.join('').replace(/\s+/g, ' ').trim();
    if (!/[\u4e00-\u9fff]/.test(newText) && !/[A-Za-z]/.test(newText)) return null;
    if (newText === text) return line;

    var hanReal = 0, latinWords = 0, latinMatch;
    for (i = 0; i < newText.length; i++) {
      var c = newText.charAt(i);
      if (c >= '\u4e00' && c <= '\u9fff' && CH.indexOf(c) < 0) hanReal++;
    }
    latinMatch = newText.match(/[A-Za-z]{2,}/g);
    if (latinMatch) latinWords = latinMatch.length;
    if (hanReal + 2 * latinWords < 3) return null;

    var hasWords = Array.isArray(line.words), newWords = null;
    if (hasWords && line.words.length) {
      newWords = [];
      var cursor = 0, pendingSpace = false;
      for (i = 0; i < line.words.length; i++) {
        var word = line.words[i];
        if (!word || typeof word.text !== 'string' || !word.text.length) return line;
        var pos = text.indexOf(word.text, cursor);
        if (pos < 0) return line;
        if (!/^\s*$/.test(text.slice(cursor, pos))) return line;
        for (j = cursor; j < pos; j++) {
          if (mask[j] && /\s/.test(text.charAt(j)) && newWords.length > 0) pendingSpace = true;
        }
        var kt = '';
        for (j = 0; j < word.text.length; j++) if (mask[pos + j]) kt += word.text.charAt(j);
        var trimmedKt = kt.replace(/\s+/g, ' ').trim();
        if (trimmedKt !== '') {
          if ((pendingSpace || /^\s/.test(kt)) && newWords.length > 0) {
            var prevW = newWords[newWords.length - 1];
            if (!/\s$/.test(prevW.text)) {
              var prevCopy = {};
              for (k in prevW) if (Object.prototype.hasOwnProperty.call(prevW, k)) prevCopy[k] = prevW[k];
              prevCopy.text = prevCopy.text + ' ';
              newWords[newWords.length - 1] = prevCopy;
            }
          }
          pendingSpace = /\s$/.test(kt);
          if (trimmedKt === word.text) {
            newWords.push(word);
          } else {
            var cp = {};
            for (k in word) if (Object.prototype.hasOwnProperty.call(word, k)) cp[k] = word[k];
            cp.text = trimmedKt;
            var first = -1, last = -1;
            for (j = 0; j < word.text.length; j++) {
              if (mask[pos + j] && !/\s/.test(word.text.charAt(j))) {
                if (first < 0) first = j;
                last = j;
              }
            }
            var n = word.text.length;
            if (typeof word.start === 'number' && isFinite(word.start) &&
                typeof word.end === 'number' && isFinite(word.end) &&
                word.end > word.start && first >= 0 && last >= first) {
              cp.start = word.start + (word.end - word.start) * first / n;
              cp.end = word.start + (word.end - word.start) * (last + 1) / n;
            }
            newWords.push(cp);
          }
        } else if (/\s/.test(kt) && newWords.length > 0) {
          pendingSpace = true;
        }
        cursor = pos + word.text.length;
      }
      if (!/^\s*$/.test(text.slice(cursor))) return line;
      if (!newWords.length) return null;
      var joined = '';
      for (i = 0; i < newWords.length; i++) joined += newWords[i].text;
      if (joined !== newText) newWords = null;
    }

    var out = {};
    for (k in line) if (Object.prototype.hasOwnProperty.call(line, k)) out[k] = line[k];
    out.text = newText;
    out.fillerTrimmed = true;
    out.sourceText = line.sourceText != null ? line.sourceText : line.text;
    if (hasWords) {
      if (newWords && newWords.length) out.words = newWords;
      else delete out.words;
    }
    if (hasWords && newWords && newWords.length) {
      var firstStart = newWords[0].start;
      var lastEnd = newWords[newWords.length - 1].end;
      if (typeof firstStart === 'number' && isFinite(firstStart)) {
        if (typeof line.start === 'number' && isFinite(line.start) && firstStart < line.start) firstStart = line.start;
        if (typeof line.end === 'number' && isFinite(line.end) && firstStart > line.end) firstStart = line.end;
      }
      if (typeof lastEnd === 'number' && isFinite(lastEnd)) {
        if (typeof line.start === 'number' && isFinite(line.start) && lastEnd < line.start) lastEnd = line.start;
        if (typeof line.end === 'number' && isFinite(line.end) && lastEnd > line.end) lastEnd = line.end;
      }
      if (typeof firstStart === 'number' && typeof lastEnd === 'number' && lastEnd > firstStart) {
        out.start = firstStart;
        out.end = lastEnd;
      }
    }
    return out;
  }
  function lastReport() { return stat; }
  function snap(line) {
    return {line:line,ref:prop(line,'ref'),text:prop(line,'text'),start:prop(line,'start'),end:prop(line,'end'),words:prop(line,'words')};
  }
  function sameLine(line, s) {
    return line === s.line && prop(line,'ref') === s.ref && prop(line,'text') === s.text && prop(line,'start') === s.start && prop(line,'end') === s.end && prop(line,'words') === s.words;
  }
  function filterDisplayLines(lines) {
    if (!Array.isArray(lines)) return lines;
    var hit = cache && cache.get(lines), same = !!hit && hit.n === lines.length;
    if (same) {
      for (var i = 0; i < lines.length; i++) {
        if (!sameLine(lines[i], hit.snap[i])) { same = false; break; }
      }
    }
    if (same) { stat = hit.report; return hit.result; }
    var out = [], snapshots = [];
    var report = {total:lines.length,kept:0,trimmed:0,hidden:{annotation:0,filler:0,loop:0}};
    var reasons = classifyLines(lines);
    for (var j = 0; j < lines.length; j++) {
      snapshots.push(snap(lines[j]));
      var kind = reasons[j];
      if (kind === null) {
        var t = trimLine(lines[j]);
        if (t === null) report.hidden.filler++;
        else {
          if (t !== lines[j]) report.trimmed++;
          out.push(t);
        }
      } else if (report.hidden[kind] !== void 0) report.hidden[kind]++;
    }
    report.kept = out.length;
    stat = report;
    if (cache) cache.set(lines, {n:lines.length,snap:snapshots,result:out,report:report});
    return out;
  }

  return {classifyLine:classifyLine,classifyLines:classifyLines,chantKey:chantKey,trimLine:trimLine,filterDisplayLines:filterDisplayLines,lastReport:lastReport};
}));

/* ===== lyric-layout.js ===== */
(function(root, factory) {
  const api = factory(
    () => typeof module === 'object' && module.exports ? require('./sentence-display-split.js') : root.FanyuSentenceDisplaySplit,
    () => typeof module === 'object' && module.exports ? require('./ktv-display207.js') : root.FanyuKtvDisplay
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FanyuLyricLayout = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(sentenceSplitter, ktvDisplayGetter) {
  "use strict";
  var _a, _b, _c, _d, _e;
  const width = 1632;
  const projectionRevision = 4, signatureCache = /* @__PURE__ */ new WeakMap();
  let measuringContext, fontRevision = 0;
  if (typeof document !== "undefined" && document.fonts) {
    (_a = document.fonts.ready) == null ? void 0 : _a.then(() => {
      fontRevision++;
    });
    (_c = (_b = document.fonts).addEventListener) == null ? void 0 : _c.call(_b, "loadingdone", () => {
      fontRevision++;
    });
    (_e = (_d = document.fonts).addEventListener) == null ? void 0 : _e.call(_d, "loadingerror", () => {
      fontRevision++;
    });
  }
  let graphemeSegmenter, wordSegmenter;
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      graphemeSegmenter = new Intl.Segmenter("zh", { granularity: "grapheme" });
      wordSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
    } catch (_) {
    }
  }
  const graphemes = (text) => graphemeSegmenter ? [...graphemeSegmenter.segment(text)].map((part) => part.segment) : Array.from(text);
  const wordBoundaryCache = /* @__PURE__ */ new Map();
  function wordBoundaries(text) {
    if (wordBoundaryCache.has(text)) return wordBoundaryCache.get(text);
    const boundaries = /* @__PURE__ */ new Set();
    if (wordSegmenter) for (const part of wordSegmenter.segment(text)) {
      boundaries.add(part.index);
      boundaries.add(part.index + part.segment.length);
    }
    if (wordBoundaryCache.size >= 256) wordBoundaryCache.delete(wordBoundaryCache.keys().next().value);
    wordBoundaryCache.set(text, boundaries);
    return boundaries;
  }
  function emWidth(text) {
    return graphemes(text).reduce((sum, glyph) => sum + (/^\s+$/u.test(glyph) ? 0.4 : /^[ilI.,'!:;|]$/.test(glyph) ? 0.4 : /^[MWmw@%&]$/.test(glyph) ? 1.1 : /^[\x20-\x7e]$/.test(glyph) ? 0.76 : 1.1), 0);
  }
  function advance(text, size, settings = {}) {
    const printable = String(text).replace(/[\r\n]/g, " ");
    if (typeof settings.measureText === "function") {
      const result = Number(settings.measureText(printable, size, settings.font || "PingFang SC"));
      if (!Number.isFinite(result) || result < 0) throw Error("当前字体测量无效，请等待字体加载后重试");
      return result;
    }
    if (typeof document !== "undefined") {
      if (!measuringContext) measuringContext = document.createElement("canvas").getContext("2d");
      if (measuringContext) {
        measuringContext.font = `${settings.weight || 700} ${size}px "${settings.font || "PingFang SC"}"`;
        return measuringContext.measureText(printable).width;
      }
    }
    return emWidth(printable) * size;
  }
  function textUnits(text) {
    const glyphs = graphemes(text), units = [];
    let offset = 0, prefix = "";
    const latin = (value) => /^[\p{Script=Latin}\p{N}\p{M}]+$/u.test(value);
    for (let i = 0; i < glyphs.length; i++) {
      const glyph = glyphs[i], start = offset;
      offset += glyph.length;
      const previous = units.at(-1);
      if (/^\s+$/u.test(glyph)) {
        if (previous) {
          previous.text += glyph;
          previous.end = offset;
          previous.latin = false;
        } else prefix += glyph;
      } else if (previous && previous.latin && (latin(glyph) || /^['’‑-]$/u.test(glyph) && latin(glyphs[i + 1] || ""))) {
        previous.text += glyph;
        previous.end = offset;
      } else if (previous && /^[,，。.、；;！!？?…）)\]】」”]$/u.test(glyph)) {
        previous.text += glyph;
        previous.end = offset;
        previous.latin = false;
      } else {
        units.push({ text: prefix + glyph, start: start - prefix.length, end: offset, latin: latin(glyph) });
        prefix = "";
      }
    }
    if (prefix) units.push({ text: prefix, start: 0, end: text.length, latin: false });
    return units;
  }
  function unitsFor(line) {
    var _a2;
    if (!((_a2 = line.words) == null ? void 0 : _a2.length)) return textUnits(line.text);
    if (line.words.map((word) => word.text).join("") !== line.text) throw Error("逐字文字与原句不一致，未生成显示分句");
    const latinWords = [...line.text.matchAll(/[\p{Script=Latin}\p{N}\p{M}]+(?:['’‑-][\p{Script=Latin}\p{N}\p{M}]+)*/gu)].map((match) => ({ start: match.index, end: match.index + match[0].length }));
    const glyphEnds = /* @__PURE__ */ new Set();
    let glyphOffset = 0;
    for (const glyph of graphemes(line.text)) {
      glyphOffset += glyph.length;
      glyphEnds.add(glyphOffset);
    }
    const units = [];
    let offset = 0, start = 0, wordStart = 0;
    line.words.forEach((word, index) => {
      offset += word.text.length;
      if (!glyphEnds.has(offset) || latinWords.some((range) => range.start < offset && offset < range.end)) return;
      units.push({ text: line.text.slice(start, offset), start, end: offset, wordStart, wordEnd: index + 1 });
      start = offset;
      wordStart = index + 1;
    });
    if (start !== line.text.length) throw Error("原句的逐字边界不完整，未生成显示分句");
    return units;
  }
  function splitUnits(units, settings = {}, sourceIndex, words) {
    const size = Number(settings.size) || 95, available = Number(settings.width) || width;
    if (!(size > 0) || !(available > 0)) throw Error("歌词显示尺寸无效");
    if (!units.length) return [];
    const text = units.map((unit) => unit.text).join("");
    const range = (start, end) => ({
      text: text.slice(units[start].start, units[end - 1].end),
      start: units[start].start,
      end: units[end - 1].end,
      wordStart: units[start].wordStart,
      wordEnd: units[end - 1].wordEnd
    });
    if (advance(text, size, settings) <= available + 0.01) return [range(0, units.length)];
    // Restore 1071 autosplit only for an oversized unit; fitting words stay intact.
    const expanded = [];
    for (const unit of units) {
      if (advance(unit.text, size, settings) <= available + 0.01) {
        expanded.push(unit);
        continue;
      }
      let offset = unit.start;
      const timed = words && Number.isInteger(unit.wordStart) ? words.slice(unit.wordStart, unit.wordEnd) : null;
      const parts = timed ? timed.map((word, i) => {
        const start = offset;
        offset += word.text.length;
        return { text: word.text, start, end: offset, wordStart: unit.wordStart + i, wordEnd: unit.wordStart + i + 1 };
      }) : [unit];
      for (const part of parts) {
        if (advance(part.text, size, settings) <= available + 0.01) {
          expanded.push(part);
          continue;
        }
        offset = part.start;
        for (const glyph of graphemes(part.text)) {
          const end = offset + glyph.length;
          expanded.push({ text: glyph, start: offset, end });
          offset = end;
        }
      }
    }
    units = expanded;
    const boundaries = wordBoundaries(text), count = units.length;
    const costs = new Array(count + 1), next = new Array(count);
    costs[count] = { rows: 0, score: 0 };
    let lastContent = "";
    const breakCosts = [0, ...units.map((unit, index) => {
      for (const glyph of unit.text) if (!/\s/u.test(glyph)) lastContent = glyph;
      if (index === count - 1) return 0;
      if (/[（(【\[「“]/u.test(lastContent)) return 48;
      if (/\s$/u.test(unit.text) || /[。！？!?；;，,、：:…]$/u.test(unit.text)) return 0;
      return !wordSegmenter || boundaries.has(unit.end) ? 2 : 24;
    })];
    for (let start = count - 1; start >= 0; start--) {
      let best;
      for (let end = start + 1; end <= count; end++) {
        const measured = advance(text.slice(units[start].start, units[end - 1].end), size, settings);
        if (measured > available + 0.01) break;
        const fill = measured / available;
        const score = costs[end].score + breakCosts[end] + 6 * (1 - fill) ** 2 + (fill < 0.24 ? 12 : 0);
        const rows = costs[end].rows + 1;
        if (!best || rows < best.rows || rows === best.rows && score < best.score) {
          best = { rows, score };
          next[start] = end;
        }
      }
      if (!best) {
        // A single grapheme can exceed the row: isolate it and continue the song.
        best = { rows: costs[start + 1].rows + 1, score: costs[start + 1].score + 999 };
        next[start] = start + 1;
      }
      costs[start] = best;
    }
    const ranges = [];
    for (let start = 0; start < count; start = next[start]) ranges.push(range(start, next[start]));
    return ranges;
  }
  function phraseRanges(source, units, settings, sourceIndex) {
    const text = source.text;
    if (manuallyRetained(source) || new RegExp("\\p{Letter}", "u").test(text.replace(new RegExp("\\p{Script=Han}", "gu"), ""))) return splitUnits(units, settings, sourceIndex, source.words);
    const separators = [...text.matchAll(/[，,。！？!?；;：:\s]+(?:[”’」』）)】\]]+\s*)?/gu)];
    const body = (value) => (value.match(new RegExp("\\p{Script=Han}", "gu")) || []).length;
    const cuts = [];
    separators.forEach((separator, index) => {
      var _a2, _b2;
      const start = separator.index, end = start + separator[0].length;
      const left = index ? separators[index - 1].index + separators[index - 1][0].length : 0;
      const right = (_b2 = (_a2 = separators[index + 1]) == null ? void 0 : _a2.index) != null ? _b2 : text.length;
      if (body(text.slice(left, start)) < 4 || body(text.slice(end, right)) < 4) return;
      if (/[,，:：]/u.test(separator[0]) && new RegExp("\\p{N}", "u").test(text[start - 1] || "") && new RegExp("\\p{N}", "u").test(text[end] || "")) return;
      const punctuation = [...separator[0].matchAll(/[^\s]/gu)].at(-1);
      const minimum = punctuation ? start + punctuation.index + punctuation[0].length : start;
      let at = -1;
      units.forEach((unit, i) => {
        if (unit.end >= minimum && unit.end <= end) at = i + 1;
      });
      if (at > 0 && at < units.length) cuts.push(at);
    });
    if (!cuts.length) return splitUnits(units, settings, sourceIndex, source.words);
    const ranges = [];
    let from = 0;
    for (const to of [...new Set(cuts), units.length]) {
      const offset = units[from].start;
      const local = units.slice(from, to).map((unit) => ({ ...unit, start: unit.start - offset, end: unit.end - offset }));
      ranges.push(...splitUnits(local, settings, sourceIndex, source.words).map((range) => ({ ...range, start: range.start + offset, end: range.end + offset })));
      from = to;
    }
    return ranges;
  }
  function textFragments(text, settings = {}) {
    return splitUnits(textUnits(text), settings);
  }
  function signature(lines) {
    const cached = signatureCache.get(lines);
    const same = cached && cached.rows.length === lines.length && lines.every((line, index) => {
      const row = cached.rows[index], words = line.words || [];
      return line === row.line && line.text === row.text && line.start === row.start && line.end === row.end && manuallyRetained(line) === row.manual && words.length === row.words.length && words.every((word, i) => word.text === row.words[i][0] && word.start === row.words[i][1] && word.end === row.words[i][2]);
    });
    if (same) return cached.value;
    const rows = lines.map((line) => ({ line, text: line.text, start: line.start, end: line.end, manual: manuallyRetained(line), words: (line.words || []).map((word) => [word.text, word.start, word.end]) }));
    const value = JSON.stringify([projectionRevision, rows.map((row) => [row.text, row.start, row.end, row.words, row.manual])]);
    signatureCache.set(lines, { rows, value });
    return value;
  }
  function projectLines(lines, settings = {}) {
    const requested = Math.max(32, Math.min(96, Number(settings.size) || 95));
    const supplied = settings.displayRanges;
    if (supplied !== void 0 && (!Array.isArray(supplied) || supplied.length > 2e4)) throw Error("显示分句测量无效");
    const projection = [];
    lines.forEach((source, sourceIndex) => {
      const units = unitsFor(source);
      let ranges;
      if (supplied) {
        const ends = new Map(units.map((unit) => [unit.end, unit])), starts = new Map(units.map((unit) => [unit.start, unit]));
        // Measured autosplit fragments must survive the existing export round trip.
        for (const row of phraseRanges(source, units, { ...settings, size: requested }, sourceIndex)) {
          if (!starts.has(row.start)) starts.set(row.start, row);
          if (!ends.has(row.end)) ends.set(row.end, row);
        }
        ranges = supplied.filter((row) => row.sourceIndex === sourceIndex);
        let consumed = 0;
        for (const row of ranges) {
          if (!Number.isInteger(row.start) || !Number.isInteger(row.end) || row.start !== consumed || row.end <= row.start || !starts.has(row.start) || !ends.has(row.end)) throw Error("显示分句边界与原文不一致");
          consumed = row.end;
        }
        if (!ranges.length || consumed !== source.text.length) throw Error("显示分句未覆盖完整原句");
        ranges = ranges.map((row) => ({ ...row, text: source.text.slice(row.start, row.end), wordStart: starts.get(row.start).wordStart, wordEnd: ends.get(row.end).wordEnd }));
      } else ranges = phraseRanges(source, units, { ...settings, size: requested }, sourceIndex);
      const total = Math.max(1, [...source.text].length);
      let used = 0;
      ranges.forEach((range, fragmentIndex) => {
        var _a2;
        const first = fragmentIndex === 0, last = fragmentIndex === ranges.length - 1;
        const count = [...range.text].length;
        let words = (_a2 = source.words) == null ? void 0 : _a2.slice(range.wordStart, range.wordEnd);
        if (words && words.map(word => word.text).join("") !== range.text) words = void 0;
        const estimatedTime = (at, edge) => {
          let offset = 0;
          for (const word of source.words || []) {
            const end = offset + word.text.length;
            if (at < end || at === end && edge === "end") return word.start + (word.end - word.start) * (at - offset) / word.text.length;
            offset = end;
          }
          return source.start + (source.end - source.start) * at / source.text.length;
        };
        const start = words ? first ? source.start : words[0].start : first ? source.start : source.words ? estimatedTime(range.start, "start") : source.start + (source.end - source.start) * used / total;
        used += count;
        const end = words ? last ? source.end : words.at(-1).end : last ? source.end : source.words ? estimatedTime(range.end, "end") : source.start + (source.end - source.start) * used / total;
        let line = source;
        if (ranges.length > 1) {
          line = {
            ...source,
            text: range.text,
            start,
            end,
            ...words ? { words } : {},
            displayMode: words ? source.displayMode : "sentence",
            timingSource: words ? "display-fragment-existing-words" : "display-estimated-from-sentence"
          };
          for (const key of ["displayEnd", "vocalTail", "referenceTiming", "recognizedText"]) delete line[key];
          if (!words) {
            delete line.words;
            delete line.alignment;
          }
        }
        projection.push({
          line,
          sourceIndex,
          sourceRange: { start: range.start, end: range.end },
          fragmentIndex,
          fragmentCount: ranges.length,
          sourceStart: source.start,
          sourceEnd: source.end,
          sourceText: source.text,
          displayTiming: ranges.length === 1 ? "source" : words ? "existing-word-boundaries" : "estimated-from-sentence"
        });
      });
    });
    if (supplied && supplied.length !== projection.length) throw Error("显示分句含有不属于当前歌词的记录");
    return projection;
  }
  function piecesFor(line) {
    var _a2;
    if ((_a2 = line.words) == null ? void 0 : _a2.length) return line.words.map((word, wordIndex) => ({ text: word.text.replace(/[\r\n]/g, " "), wordIndex, start: word.start, end: word.end }));
    return [{ text: line.text.replace(/[\r\n]/g, " "), wordIndex: null }];
  }
  function layout(line, settings = {}, lane = 0) {
    const fontSize = Math.max(32, Math.min(96, Number(settings.size) || 95));
    const pieces = piecesFor(line), text = pieces.map((piece) => piece.text).join("");
    const measuredWidth = advance(text, fontSize, settings), overflow = measuredWidth > width + 0.01;
    const dx = Math.max(-144, Math.min(144, Number(settings.offsetX) || 0));
    const dy = Math.max(-600, Math.min(60, Number(settings.offsetY) || 0));
    const lineHeight = fontSize * 1.12, x = (lane ? 1776 : 144) + dx, align = lane ? "right" : "left";
    const y = Number.isFinite(settings.layoutY) ? settings.layoutY : (lane ? 900 : 720) + dy;
    return {
      rows: [{ text, pieces, width: measuredWidth, x, y, align }],
      fontSize,
      requestedSize: fontSize,
      lineHeight,
      x,
      y,
      align,
      width,
      height: lineHeight,
      emergencyBreak: false,
      overflow,
      overflowMessage: overflow ? "本句需要按完整词分成显示片段；字号保持不变。" : null,
      scaled: false,
      needsReview: overflow,
      readabilityLimited: overflow
    };
  }
  const displayLines = (lines) => lines;
  const languageDisplayCache = /* @__PURE__ */ new WeakMap();
  const manuallyRetained = (line) => line.textSource === "manual" || ["manual-sentence", "manual-word-split", "manual-aligned"].includes(line.timingSource);
  function detectMinnanContext(context = {}) {
    const blobs = [];
    if (typeof context.title === "string") blobs.push(context.title);
    if (typeof context.name === "string") blobs.push(context.name);
    if (typeof context.file === "string") blobs.push(context.file);
    if (typeof context.path === "string") blobs.push(context.path);
    if (Array.isArray(context.tags)) blobs.push(context.tags.join(" "));
    if (typeof context.language === "string") blobs.push(context.language);
    if (typeof context.lang === "string") blobs.push(context.lang);
    const hay = blobs.join("\n");
    if (/闽南/.test(hay)) return { matched: true, reason: "title-or-tag-minnan" };
    const lang = String(context.language || context.lang || "").trim().toLowerCase();
    if (lang === "nan" || lang.startsWith("nan-") || lang === "nan_tw" || lang === "zh-min-nan" || lang === "zh-minnan")
      return { matched: true, reason: "language-code-nan" };
    if (Array.isArray(context.lines)) {
      for (const line of context.lines) {
        const lineLang = String((line == null ? void 0 : line.language) || (line == null ? void 0 : line.lang) || "").trim().toLowerCase();
        if (lineLang === "nan" || lineLang.startsWith("nan-") || lineLang === "zh-min-nan")
          return { matched: true, reason: "line-language-nan" };
      }
    }
    return { matched: false, reason: null };
  }
  const EDGE_FILLER = "嗯啊哦呜嗚啦呀诶欸呐哈哼噢喔耶哟哎唉哇嘿呦咿呃喂嗨吔咧哩呵吼嘞";
  const edgeTail = new RegExp("(?:[\\s，,。！？!?、~～…]+[" + EDGE_FILLER + "\\s，,。！？!?、~～…]*[" + EDGE_FILLER + "][\\s，,。！？!?、~～…]*|[" + EDGE_FILLER + "]{2,}[\\s，,。！？!?、~～…]*)$", "u");
  const edgeHead = new RegExp("^[\\s]*[" + EDGE_FILLER + "]+(?:[\\s，,。！？!?、~～…]+)", "u");
  const bracketNote = /[（(【\[]([^（）()【】\[\]]*)[）)】\]]/gu;
  const performanceNote = /^(?:合|合唱|和声|和聲|口白|旁白|独白|獨白|念白|间奏|間奏|前奏|尾奏|伴唱|伴奏|主唱|主歌|副歌|男|女|男声|男聲|女声|女聲|注|注释|註釋|重复|重複|chorus|verse(?:\s*\d+)?|intro|outro|instrumental|spoken)(?:\s*[:：].*)?$/iu;
  const fillerText = new RegExp("^[" + EDGE_FILLER + "]+$", "u");
  function isFillerText(value) {
    const text = String(value || "").replace(/[\s\p{P}\p{S}]/gu, "");
    return text.length > 0 && text.length <= 8 && fillerText.test(text);
  }
  function withoutNotes(text) {
    return text.replace(bracketNote, (all, note) => performanceNote.test(note.trim()) || isFillerText(note) ? "" : all);
  }
  function trimFillerEdges(line) {
    if (!line || typeof line.text !== "string") return line;
    let text = withoutNotes(line.text), cutHead = 0, cutTail = 0;
    const symbolHead = /^\s*[/／|｜·•●]+\s*/u.exec(text), symbolTail = /\s*[/／|｜·•●]+\s*$/u.exec(text);
    if (symbolTail) { cutTail = symbolTail[0].length; text = text.slice(0, -cutTail); }
    if (symbolHead) { cutHead = symbolHead[0].length; text = text.slice(cutHead); }
    const tail = edgeTail.exec(text);
    if (tail && tail.index > 0 && /[^\s]/u.test(text.slice(0, tail.index))) {
      cutTail += text.length - tail.index;
      text = text.slice(0, tail.index);
    }
    const head = edgeHead.exec(text);
    if (head && head[0].length < text.length && new RegExp("\\p{Script=Han}|\\p{Letter}", "u").test(text.slice(head[0].length))) {
      cutHead += head[0].length;
      text = text.slice(head[0].length);
    }
    if (text === line.text || !text.trim()) return line;
    const result = { ...line, text, fillerTrimmed: true, sourceText: line.sourceText != null ? line.sourceText : line.text };
    if (line.words && line.words.length) {
      // Reuse whole original timed words only. A cut inside a word has no new timing evidence.
      const noteFree = withoutNotes(line.text), keepStart = cutHead, keepEnd = noteFree.length - cutTail;
      let offset = 0;
      const words = line.words.filter((word) => {
        const clean = withoutNotes(word.text), from = offset;
        offset += clean.length;
        return clean === word.text && from >= keepStart && offset <= keepEnd && clean.length > 0;
      });
      if (words.map((word) => word.text).join("") === text) result.words = words;
      else {
        delete result.words;
        delete result.alignment;
        result.displayMode = "sentence";
        result.timingSource = "display-filtered-from-sentence";
      }
    }
    return result;
  }
  function liveDisplayPolicy(lines, context = {}) {
    var _a2, _b2, _c2, _d2;
    if (!Array.isArray(lines)) {
      return Object.freeze({
        chineseDominant: false,
        strongChineseContext: false,
        han: 0,
        hanLines: 0,
        latinWords: 0,
        minnanHidden: false,
        adjacentFillerSourceIndices: Object.freeze([]),
        isolatedFillerSourceIndices: Object.freeze([]),
        fillerTrimmedSourceIndices: Object.freeze([]),
        manualHiddenSourceIndices: Object.freeze([]),
        manualShownSourceIndices: Object.freeze([]),
        sourceDecisions: Object.freeze([]),
        hiddenSourceIndices: Object.freeze([]),
        visibleSourceIndices: Object.freeze([]),
        loopRuns: Object.freeze([]),
        visibleLines: Object.freeze([])
      });
    }
    const allowMinnan = Boolean(context && context.allowVerifiedMinnan === true);
    const minnan = allowMinnan ? { matched: false, reason: null } : detectMinnanContext({ ...context, lines });
    if (minnan.matched) {
      const hiddenSourceIndices2 = Object.freeze(lines.map((_, index) => index));
      const sourceDecisions2 = Object.freeze(lines.map((line, sourceIndex) => Object.freeze({
        sourceIndex,
        visibility: "hide",
        reason: "minnan-hide"
      })));
      return Object.freeze({
        chineseDominant: false,
        strongChineseContext: false,
        han: 0,
        hanLines: 0,
        latinWords: 0,
        minnanHidden: true,
        minnanReason: minnan.reason,
        adjacentFillerSourceIndices: Object.freeze([]),
        isolatedFillerSourceIndices: Object.freeze([]),
        fillerTrimmedSourceIndices: Object.freeze([]),
        manualHiddenSourceIndices: Object.freeze([]),
        manualShownSourceIndices: Object.freeze([]),
        sourceDecisions: sourceDecisions2,
        hiddenSourceIndices: hiddenSourceIndices2,
        visibleSourceIndices: Object.freeze([]),
        loopRuns: Object.freeze([]),
        visibleLines: Object.freeze([])
      });
    }
    const manualFlags = lines.map(manuallyRetained);
    const visibilityOverrides = lines.map((line) => ["show", "hide"].includes(line.liveVisibility) ? line.liveVisibility : "auto");
    const automaticEligible = (index) => !manualFlags[index] && visibilityOverrides[index] === "auto";
    const cached = languageDisplayCache.get(lines);
    const wordSignature = signature(lines);
    if (cached && cached.allowMinnan === allowMinnan && cached.wordSignature === wordSignature && cached.source.length === lines.length && lines.every((line, i) => line === cached.source[i] && line.text === cached.texts[i] && line.start === cached.starts[i] && line.end === cached.ends[i] && manualFlags[i] === cached.manualFlags[i] && visibilityOverrides[i] === cached.visibilityOverrides[i])) return cached.policy;
    let han = 0, hanLines = 0, latinWords = 0;
    const counts = lines.map((line) => {
      const text = String(line.text || ""), count = (text.match(new RegExp("\\p{Script=Han}", "gu")) || []).length;
      const tokens = (text.match(new RegExp("\\p{Script=Latin}+(?:['’‑-]\\p{Script=Latin}+)*", "gu")) || []).map((word) => word.toLocaleLowerCase("en").replace(/’/g, "'"));
      han += count;
      if (count) hanLines++;
      latinWords += tokens.length;
      const otherLetters = new RegExp("\\p{Letter}", "u").test(text.replace(new RegExp("\\p{Script=Latin}", "gu"), ""));
      return { count, tokens, pureEnglish: tokens.length > 0 && !otherLetters };
    });
    const chineseDominant = han >= 10 && hanLines >= 2 && han > latinWords;
    const strongChineseContext = chineseDominant && han >= 40 && hanLines >= 4 && hanLines / lines.length >= 0.6;
    const phraseSources = /* @__PURE__ */ new Map();
    if (strongChineseContext) counts.forEach((row, index) => {
      if (!automaticEligible(index) || !row.pureEnglish || !Number.isFinite(lines[index].start) || !Number.isFinite(lines[index].end) || lines[index].end <= lines[index].start) return;
      for (let at = 0; at + 6 <= row.tokens.length; at++) {
        const phrase = row.tokens.slice(at, at + 6).join(" ");
        if (!phraseSources.has(phrase)) phraseSources.set(phrase, /* @__PURE__ */ new Set());
        phraseSources.get(phrase).add(index);
      }
    });
    const hiddenSourceIndices = [], loopRuns = [], automaticReasons = /* @__PURE__ */ new Map();
    let run = [];
    function analyze(indices) {
      let sungSeconds = 0, previousEnd = -Infinity, wordCount = 0, maxGap = 0, repeatedElsewhere = false;
      const runIndices = new Set(indices);
      const sentences = /* @__PURE__ */ new Map(), phrases = /* @__PURE__ */ new Map(), singleWords = /* @__PURE__ */ new Map(), sharedLongPhrases = /* @__PURE__ */ new Map();
      for (const index of indices) {
        const line = lines[index], tokens = counts[index].tokens;
        if (Number.isFinite(previousEnd)) maxGap = Math.max(maxGap, line.start - previousEnd);
        sungSeconds += Math.max(0, line.end - Math.max(line.start, previousEnd));
        previousEnd = Math.max(previousEnd, line.end);
        wordCount += tokens.length;
        for (let at = 0; at + 6 <= tokens.length; at++) {
          const words = tokens.slice(at, at + 6), phrase = words.join(" "), elsewhere = phraseSources.get(phrase);
          if (elsewhere && [...elsewhere].some((sourceIndex) => !runIndices.has(sourceIndex))) repeatedElsewhere = true;
          if (new Set(words).size >= 3) {
            if (!sharedLongPhrases.has(phrase)) sharedLongPhrases.set(phrase, /* @__PURE__ */ new Set());
            sharedLongPhrases.get(phrase).add(index);
          }
        }
        const sentence = tokens.join(" ");
        if (tokens.length > 1) sentences.set(sentence, (sentences.get(sentence) || 0) + 1);
        else singleWords.set(sentence, (singleWords.get(sentence) || 0) + 1);
        for (let at = 0; at + 3 <= tokens.length; at++) {
          const phrase = tokens.slice(at, at + 3).join(" ");
          phrases.set(phrase, (phrases.get(phrase) || 0) + 1);
        }
      }
      const repeated = [...sentences.values()].some((count) => count >= 2) || [...phrases.values()].some((count) => count >= 2) || [...singleWords.values()].some((count) => count >= 3);
      return {
        sungSeconds,
        wordCount,
        maxGap,
        repeated,
        repeatedElsewhere,
        sharedLongPhrase: [...sharedLongPhrases.values()].some((sources) => sources.size >= 2)
      };
    }
    function hideRun(indices, evidence, reason) {
      hiddenSourceIndices.push(...indices);
      for (const index of indices) automaticReasons.set(index, reason);
      loopRuns.push(Object.freeze({ sourceIndices: Object.freeze(indices.slice()), sungSeconds: evidence.sungSeconds, reason }));
    }
    function finishRun() {
      if (!run.length) return;
      const evidence = analyze(run);
      if (run.length >= 3 && evidence.sungSeconds >= 8 && (evidence.repeated || evidence.repeatedElsewhere)) {
        hideRun(run, evidence, evidence.repeated ? "long-repeated-English-passage" : "English-passage-repeated-elsewhere");
      } else if (strongChineseContext) {
        const groups = [];
        for (const index of run) {
          const group = groups.length ? groups[groups.length - 1] : null;
          if (!group || lines[index].start - lines[group[group.length - 1]].end > 2) groups.push([index]);
          else group.push(index);
        }
        for (const group of groups) {
          const part = analyze(group);
          if (part.sungSeconds < 16 || part.wordCount < 24 || part.maxGap > 2) continue;
          if (group.length >= 4) hideRun(group, part, "sustained-English-passage-in-Chinese-song");
          else if (group.length === 2 && part.sharedLongPhrase) hideRun(group, part, "long-two-cue-repeated-English-passage");
        }
      }
      run = [];
    }
    if (chineseDominant) counts.forEach((line, index) => {
      if (!automaticEligible(index) || !line.pureEnglish || !Number.isFinite(lines[index].start) || !Number.isFinite(lines[index].end) || lines[index].end <= lines[index].start) {
        finishRun();
        return;
      }
      if (run.length && lines[index].start - lines[run[run.length - 1]].end > 8) finishRun();
      run.push(index);
    });
    finishRun();
    if (chineseDominant) {
      const alreadyHidden = new Set(hiddenSourceIndices);
      for (let index = 0; index < counts.length; index++) {
        if (alreadyHidden.has(index) || !automaticEligible(index) || !counts[index].pureEnglish) continue;
        hiddenSourceIndices.push(index);
        automaticReasons.set(index, "pure-English-line-in-Chinese-song");
      }
    }
    const fillerWords = /* @__PURE__ */ new Set(["ya", "yeah", "oh", "ah", "yo", "hey"]);
    const adjacentFillerSourceIndices = /* @__PURE__ */ new Set();
    for (const passage of loopRuns) {
      const first = passage.sourceIndices[0], last = passage.sourceIndices[passage.sourceIndices.length - 1];
      for (const [index, gap] of [[first - 1, lines[first].start - ((_b2 = (_a2 = lines[first - 1]) == null ? void 0 : _a2.end) != null ? _b2 : Infinity)], [last + 1, ((_d2 = (_c2 = lines[last + 1]) == null ? void 0 : _c2.start) != null ? _d2 : Infinity) - lines[last].end]]) {
        const row = counts[index], source = lines[index];
        if (!row || !source || !automaticEligible(index) || !Number.isFinite(gap) || gap < 0 || gap > 2 || !Number.isFinite(source.start) || !Number.isFinite(source.end) || source.end <= source.start || row.count < 1 || row.count > 3 || row.tokens.length < 5 || !row.tokens.every((token) => fillerWords.has(token))) continue;
        if (new RegExp("\\p{Letter}", "u").test(String(source.text).replace(/[\p{Script=Han}\p{Script=Latin}\p{M}]/gu, ""))) continue;
        const frequencies = /* @__PURE__ */ new Map();
        for (const token of row.tokens) frequencies.set(token, (frequencies.get(token) || 0) + 1);
        if ([...frequencies.values()].some((count) => count >= 5)) adjacentFillerSourceIndices.add(index);
      }
    }
    for (const index of adjacentFillerSourceIndices) automaticReasons.set(index, "adjacent-repeated-filler");
    const isolatedFillerSourceIndices = /* @__PURE__ */ new Set();
    const isChineseFillerText = (value) => {
      const t = withoutNotes(String(value || "")).trim();
      return !/[\p{L}\p{N}]/u.test(t) || performanceNote.test(t) || isFillerText(t);
    };
    for (let index = 0; index < lines.length; index++) {
      if (!automaticEligible(index) || adjacentFillerSourceIndices.has(index)) continue;
      const source = lines[index];
      if (!isChineseFillerText(source == null ? void 0 : source.text)) continue;
      isolatedFillerSourceIndices.add(index);
      automaticReasons.set(index, "isolated-chinese-filler");
    }
    const manualHiddenSourceIndices = visibilityOverrides.flatMap((decision, index) => decision === "hide" ? [index] : []);
    const manualShownSourceIndices = visibilityOverrides.flatMap((decision, index) => decision === "show" ? [index] : []);
    hiddenSourceIndices.push(...adjacentFillerSourceIndices);
    hiddenSourceIndices.push(...isolatedFillerSourceIndices);
    hiddenSourceIndices.push(...manualHiddenSourceIndices);
    hiddenSourceIndices.sort((a, b) => a - b);
    const hidden = new Set(hiddenSourceIndices), visibleSourceIndices = lines.flatMap((line, index) => hidden.has(index) ? [] : [index]);
    const sourceDecisions = Object.freeze(lines.map((line, sourceIndex) => Object.freeze({
      sourceIndex,
      visibility: hidden.has(sourceIndex) ? "hide" : "show",
      reason: visibilityOverrides[sourceIndex] === "hide" ? "manual-hide" : visibilityOverrides[sourceIndex] === "show" ? "manual-show" : manualFlags[sourceIndex] ? "manual-protected" : automaticReasons.get(sourceIndex) || "default"
    })));
    const policy = Object.freeze({
      chineseDominant,
      strongChineseContext,
      han,
      hanLines,
      latinWords,
      minnanHidden: false,
      adjacentFillerSourceIndices: Object.freeze([...adjacentFillerSourceIndices].sort((a, b) => a - b)),
      isolatedFillerSourceIndices: Object.freeze([...isolatedFillerSourceIndices].sort((a, b) => a - b)),
      manualHiddenSourceIndices: Object.freeze(manualHiddenSourceIndices),
      manualShownSourceIndices: Object.freeze(manualShownSourceIndices),
      sourceDecisions,
      hiddenSourceIndices: Object.freeze(hiddenSourceIndices),
      visibleSourceIndices: Object.freeze(visibleSourceIndices),
      loopRuns: Object.freeze(loopRuns),
      fillerTrimmedSourceIndices: Object.freeze(visibleSourceIndices.filter((index) => automaticEligible(index) && trimFillerEdges(lines[index]) !== lines[index])),
      visibleLines: (() => {
        const trimmed = visibleSourceIndices.map((index) => automaticEligible(index) ? trimFillerEdges(lines[index]) : lines[index]);
        return hiddenSourceIndices.length || trimmed.some((line, i) => line !== lines[visibleSourceIndices[i]]) ? Object.freeze(trimmed) : lines;
      })()
    });
    languageDisplayCache.set(lines, { allowMinnan, source: lines.slice(), texts: lines.map((line) => line.text), starts: lines.map((line) => line.start), ends: lines.map((line) => line.end), manualFlags, visibilityOverrides, wordSignature, policy });
    return policy;
  }
  const liveDisplayLines = (lines, context) => liveDisplayPolicy(lines, context).visibleLines;
  const preparedDisplayCache = new WeakMap();
  const prepSnap = (line) => line && typeof line === "object"
    ? { ref: line, text: line.text, start: line.start, end: line.end, liveVisibility: line.liveVisibility, words: line.words }
    : { ref: line };
  const prepMatch = (snap, line) => snap.ref === line &&
    (!line || typeof line !== "object" || (snap.text === line.text && snap.start === line.start && snap.end === line.end && snap.liveVisibility === line.liveVisibility && snap.words === line.words));
  function prepareDisplayLines(lines, context) {
    const splitter = sentenceSplitter();
    const allowMinnan = Boolean(context && context.allowVerifiedMinnan === true);
    if (Array.isArray(lines)) {
      const hit = preparedDisplayCache.get(lines);
      if (hit && hit.length === lines.length && hit.splitter === splitter && hit.context === context && hit.allowMinnan === allowMinnan) {
        let valid = true;
        for (let i = 0; i < lines.length; i++) {
          if (!prepMatch(hit.lines[i], lines[i])) { valid = false; break; }
        }
        if (valid) return hit.result;
      }
    }
    // 1071 first splits display sentences, then applies its visibility policy once.
    // 打上来源句序号，这样拆开后仍能认出中英混排句里的英文词，避免被当成零星英文藏掉。
    const source = Array.isArray(lines) ? lines.map((line, sourceIndex) => Object.assign({}, line, { __displaySourceIndex: sourceIndex })) : lines;
    const filteredSource = liveDisplayLines(source, context);
    const result = liveDisplayLines(splitter ? splitter.splitSentenceDisplayLines(filteredSource) : filteredSource, context);
    if (Array.isArray(lines)) {
      preparedDisplayCache.set(lines, {
        length: lines.length,
        splitter,
        context,
        allowMinnan,
        lines: lines.map(prepSnap),
        result
      });
    }
    return result;
  }
  function prepareCalibratedDisplay(previous, next, context, time, plan, priorDisplay) {
    if (!Array.isArray(previous) || !Array.isArray(next) || previous.length !== next.length ||
        previous.some((line, index) => line.start !== next[index].start || line.end !== next[index].end)) return null;
    const tagged = lines => lines.map((line, calibrationSourceIndex) => ({ ...line, calibrationSourceIndex }));
    const oldLines = priorDisplay?.lines || prepareDisplayLines(tagged(previous), context);
    const oldWindows = priorDisplay?.windows || plan(oldLines);
    const protectedSources = new Set(previous.flatMap((line, index) => line.start <= time ? [index] : []));
    // A preview already on screen belongs to the same stable frame as the sung line.
    for (const window of oldWindows) if ((window.displayStart ?? window.start) <= time)
      protectedSources.add(window.line.calibrationSourceIndex);
    const fresh = prepareDisplayLines(tagged(next), context);
    const lines = [...oldLines.filter(line => protectedSources.has(line.calibrationSourceIndex)),
      ...fresh.filter(line => !protectedSources.has(line.calibrationSourceIndex))]
      .sort((a, b) => a.calibrationSourceIndex - b.calibrationSourceIndex || a.start - b.start);
    const retained = oldWindows.filter(window => protectedSources.has(window.line.calibrationSourceIndex));
    const upcoming = plan(lines).filter(window => !protectedSources.has(window.line.calibrationSourceIndex));
    for (const window of upcoming) {
      const boundary = retained.filter(old => old.lane === window.lane && (old.displayEnd ?? old.end) <= (window.singStart ?? window.line.start))
        .reduce((end, old) => Math.max(end, old.displayEnd ?? old.end), 0);
      window.start = window.displayStart = Math.max(window.displayStart ?? window.start, boundary);
      if (Number.isFinite(window.visibilityStart)) window.visibilityStart = window.start;
    }
    return { lines, windows: [...retained, ...upcoming].sort((a, b) => a.start - b.start) };
  }
  const needsWrap = (lines, settings = {}) => lines.some((line) => advance(line.text, Number(settings.size) || 95, settings) > width);
  return {
    layout,
    advance,
    projectLines,
    textFragments,
    signature,
    needsWrap,
    displayLines,
    liveDisplayLines,
    prepareDisplayLines,
    prepareCalibratedDisplay,
    liveDisplayPolicy,
    detectMinnanContext,
    measurementRevision: () => projectionRevision * 1e6 + fontRevision
  };
});

/* ===== title-cards.js ===== */
(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FanyuTitleCards = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  function create(songStart = 0) {
    return { songStart, start: songStart + 30, end: songStart + 45, title: "", artist: "", creator: "", source: "manual" };
  }
  function normalize(settings = {}) {
    const raw = Array.isArray(settings.titleCards) ? settings.titleCards : settings.title || settings.artist || settings.creator ? [{ ...create(), title: settings.title, artist: settings.artist, creator: settings.creator }] : [];
    const cards = raw.map((card) => {
      var _a;
      if (![card.start, card.end].every(Number.isFinite) || card.start < 0 || card.end <= card.start) throw Error("歌名卡片的出现时间须不小于 0，消失时间须晚于出现时间");
      const songStart = (_a = card.songStart) != null ? _a : Math.max(0, card.start - 30);
      if (!Number.isFinite(songStart) || songStart < 0) throw Error("歌曲起点须为不小于 0 的秒数");
      const text = (value) => String(value || "").trim().slice(0, 100);
      return { songStart, start: card.start, end: card.end, title: text(card.title), artist: text(card.artist), creator: text(card.creator), source: card.source === "filename-pending" ? card.source : "manual" };
    });
    const ordered = cards.filter((card) => card.title || card.artist || card.creator).sort((a, b) => a.start - b.start);
    for (let i = 1; i < ordered.length; i++) if (ordered[i].start < ordered[i - 1].end) throw Error("歌名卡片的显示时间不能重叠，请调整出现或消失时间");
    return cards;
  }
  function filenameSuggestion(name) {
    const stem = String(name || "").replace(/\.(mp3|m4a|aac|wav|flac|aiff?|ogg|mp4)$/i, "");
    const parts = stem.split(/\s+[-–—]\s+/u).map((part) => part.trim());
    if (parts.length !== 2 || parts.some((part) => !part || part.length > 100)) return null;
    return { artist: parts[0], title: parts[1], source: "filename-pending" };
  }
  function prefill(cards, name) {
    const clean = normalize({ titleCards: cards });
    if (clean.length > 1 || clean.some((card) => card.title || card.artist || card.creator)) return clean;
    const suggestion = filenameSuggestion(name);
    return suggestion ? [{ ...clean[0] || create(), ...suggestion }] : clean;
  }
  const graphemes = (text) => typeof Intl !== "undefined" && typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(text)].map((part) => part.segment) : Array.from(text);
  const width = (text) => graphemes(text).reduce((sum, glyph) => sum + (/\s/u.test(glyph) ? 0.4 : /^[MWmw@%&]$/.test(glyph) ? 1.1 : /^[\x20-\x7e]$/.test(glyph) ? 0.85 : 1.1), 0);
  function layout(card) {
    const maximum = 1500, mainSize = 132;
    let titleRows = card.title ? [card.title] : [];
    if (card.title && width(card.title) * mainSize > maximum) {
      const chars = graphemes(card.title);
      let best = Infinity, at = 0;
      for (let i = 1; i < chars.length; i++) {
        if (/[A-Za-z0-9]/.test(chars[i - 1]) && /[A-Za-z0-9]/.test(chars[i])) continue;
        const score = Math.max(width(chars.slice(0, i).join("")), width(chars.slice(i).join("")));
        if (score < best) {
          best = score;
          at = i;
        }
      }
      if (at) titleRows = [chars.slice(0, at).join(""), chars.slice(at).join("")];
    }
    const titleSize = Math.floor(Math.min(mainSize, maximum / Math.max(1, ...titleRows.map(width))) * 100) / 100;
    const double = titleRows.length > 1;
    const rows = titleRows.map((text, i) => ({ text, x: 960, y: double ? 108 + i * 145 : 150, size: titleSize, kind: "title" }));
    for (const [kind, text, size, y] of [["artist", card.artist && `歌手：${card.artist}`, 54, double ? 420 : 330], ["creator", card.creator && `视频制作：${card.creator}`, 44, double ? 500 : 415]]) {
      if (text) rows.push({ text, x: 960, y, size: Math.floor(Math.min(size, maximum / width(text)) * 100) / 100, kind });
    }
    return rows;
  }
  function active(cards, time) {
    return cards.find((card) => (card.title || card.artist || card.creator) && time >= card.start && time < card.end) || null;
  }
  function motion(card, settings = {}) {
    const duration = Math.max(0, card.end - card.start);
    const seconds = (value, fallback) => Math.min(2, Math.max(0, Number.isFinite(Number(value)) ? Number(value) : fallback));
    return {
      fadeIn: settings.enterEffect === "none" ? 0 : Math.min(seconds(settings.fadeIn, 0.3), duration / 4),
      fadeOut: settings.exitEffect === "none" ? 0 : Math.min(seconds(settings.fadeOut, 0.3), duration / 4)
    };
  }
  function opacity(card, settings, time) {
    if (time < card.start || time >= card.end) return 0;
    const { fadeIn, fadeOut } = motion(card, settings);
    return Math.min(1, fadeIn ? Math.max(0, (time - card.start) / fadeIn) : 1, fadeOut ? Math.max(0, (card.end - time) / fadeOut) : 1);
  }
  let lastPaintKey = "", lastPaintRows = [];
  function paint(canvas, cards, settings, time) {
    var _a, _b;
    const context = canvas.getContext("2d");
    context.clearRect(0, 0, 1920, 1080);
    const card = active(cards, time);
    canvas.setAttribute("aria-label", card ? [card.title, card.artist, card.creator].filter(Boolean).join("，") : "");
    if (!card) return;
    const key = JSON.stringify([card.title, card.artist, card.creator]);
    if (key !== lastPaintKey) {
      lastPaintKey = key;
      lastPaintRows = layout(card);
    }
    context.save();
    context.globalAlpha = opacity(card, settings, time);
    context.textAlign = "center";
    context.textBaseline = "top";
    context.lineJoin = "round";
    context.strokeStyle = settings.outline || "#101010";
    context.fillStyle = settings.base || "#ffffff";
    context.lineWidth = ((_a = settings.outlineWidth) != null ? _a : 3) * 2;
    context.shadowColor = settings.shadow !== false ? "#00000080" : "transparent";
    context.shadowOffsetX = settings.shadow !== false ? 1 : 0;
    context.shadowOffsetY = settings.shadow !== false ? 1 : 0;
    for (const row of lastPaintRows) {
      context.font = `700 ${row.size}px "${settings.font || "PingFang SC"}"`;
      if (((_b = settings.outlineWidth) != null ? _b : 3) > 0) context.strokeText(row.text, row.x, row.y);
      context.fillText(row.text, row.x, row.y);
    }
    context.restore();
  }
  return { create, normalize, filenameSuggestion, prefill, layout, active, motion, opacity, paint };
});

/* ===== font-metrics.js ===== */
(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FanyuFontMetrics = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  const factors = Object.freeze({
    "PingFang SC": 1.4,
    "PingFang TC": 1.4,
    "Smiley Sans": 1.2,
    DouyinSans: 1.202,
    "LXGW Marker Gothic": 1.317,
    ChillCalligraphyChunQiu: 1.2,
    "Source Han Serif SC": 1.437,
    "ZCOOL KuaiLe": 1.065,
    MiSans: 1.326
  });
  function assFont(font) {
    return { "Smiley Sans": "Smiley Sans Oblique", MiSans: "MiSans Heavy" }[font] || font;
  }
  function assSize(font, logicalSize) {
    const factor = factors[font] || 1;
    return Math.round(logicalSize * factor * 100) / 100;
  }
  function assTopOffset(font, logicalSize) {
    return font === "PingFang SC" ? Math.round(logicalSize * 0.19 * 100) / 100 : 0;
  }
  return { assSize, assFont, assTopOffset };
});

/* ===== karaoke.js ===== */
(function(root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./lyric-layout") : root.FanyuLyricLayout, typeof module === "object" && module.exports ? require("./title-cards") : root.FanyuTitleCards, typeof module === "object" && module.exports ? require("./font-metrics") : root.FanyuFontMetrics, typeof module === "object" && module.exports ? require("../jc001-f-render/media-motion") : root.FanyuMediaMotion, typeof module === "object" && module.exports ? require("./lyric-motion") : root.FanyuLyricMotion);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FanyuKaraoke = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function(lyricLayout, titleCards, fontMetrics, mediaMotion, lyricMotion) {
  "use strict";
  const fonts = Object.freeze([
    ["PingFang SC", "苹方（简体）"],
    ["Hiragino Sans GB", "冬青黑体"],
    ["Heiti SC", "黑体（简体）"],
    ["Songti SC", "宋体（简体）"],
    ["Kaiti SC", "楷体（简体）"],
    ["PingFang TC", "苹方（繁体）"],
    ["Heiti TC", "黑体（繁体）"],
    ["Songti TC", "宋体（繁体）"],
    ["Kaiti TC", "楷体（繁体）"],
    ["Arial", "Arial（西文）"],
    ["Helvetica Neue", "Helvetica Neue（西文）"],
    ["Avenir Next", "Avenir Next（西文）"],
    ["Georgia", "Georgia（西文）"],
    ["Times New Roman", "Times New Roman（西文）"],
    ["Verdana", "Verdana（西文）"]
  ].map(([value, label]) => Object.freeze({ value, label })));
  function validate(lines) {
    if (!Array.isArray(lines)) throw Error("歌词必须是数组");
    let previous = -1;
    for (const line of lines) {
      if (!Number.isFinite(line.start) || !Number.isFinite(line.end) || line.start < 0 || line.end <= line.start || line.start < previous || typeof line.text !== "string" || !line.text.trim()) throw Error("歌词须按开始时间排列，且结束时间晚于开始时间");
      if (line.liveVisibility != null && !["show", "hide"].includes(line.liveVisibility)) throw Error("歌词上屏设置无效");
      previous = line.start;
      if (line.words != null) {
        if (!Array.isArray(line.words) || !line.words.length) throw Error("逐字时间不能为空");
        let end = line.start;
        for (const word of line.words) {
          if (typeof word.text !== "string" || !word.text || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < end - 1e-3 || word.end <= word.start || word.end > line.end + 1e-3) throw Error("逐字时间须在本句内，按顺序且不重叠");
          end = word.end;
        }
        if (line.words.map((w) => w.text).join("") !== line.text) throw Error("逐字文字与整句不一致，请先修订逐字文字");
      }
    }
    windows(lines);
    return lines;
  }
  function style(input = {}) {
    let renderMotion;
    if (input.renderMotion != null) {
      const m = input.renderMotion;
      if (m.version !== 1 || !["fade", "rise", "none"].includes(m.preset)) throw Error("不支持的字幕动画设置");
      const seconds = (v) => {
        if (v == null) return 0.3;
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 2) throw Error("字幕动画时长无效");
        return v;
      };
      renderMotion = { version: 1, preset: m.preset, enter: m.enter !== false, exit: m.exit !== false, enterSeconds: seconds(m.enterSeconds), exitSeconds: seconds(m.exitSeconds) };
    }
    const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    const emphasisIn = input.emphasis && typeof input.emphasis === "object" ? input.emphasis : {};
    const emphasisWords = typeof emphasisIn.words === "string" ? emphasisIn.words.split(/[\s,，、;；|]+/).map(w => w.trim()).filter(Boolean).filter((w, i, arr) => arr.indexOf(w) === i).slice(0, 12).map(w => w.slice(0, 20)).join(",") : "";
    const emphasis = {
      enabled: emphasisIn.enabled === true,
      words: emphasisWords,
      color: color(emphasisIn.color, "#ffe24a"),
      scale: Math.max(1, Math.min(1.6, Number.isFinite(Number(emphasisIn.scale)) ? Number(emphasisIn.scale) : 1.15)),
      box: emphasisIn.box === true
    };
    return { ...renderMotion ? { renderMotion } : {}, ...["top", "middle", "bottom"].includes(input.position) ? { position: input.position } : {}, minTailHold: Number.isFinite(Number(input.minTailHold)) ? Math.min(1, Math.max(0, Number(input.minTailHold))) : 0.35, previewLead: Number.isFinite(Number(input.previewLead)) ? Math.min(8, Math.max(0, Number(input.previewLead))) : 4, holdCompleted: input.holdCompleted === true, mediaEnd: Number.isFinite(input.mediaEnd) && input.mediaEnd > 0 ? input.mediaEnd : null, offsetX: Math.max(-144, Math.min(144, Number(input.offsetX) || 0)), offsetY: Math.max(-600, Math.min(60, Number(input.offsetY) || 0)), sweepMode: input.sweepMode === "follow" ? "follow" : "uniform", tailHold: Math.min(3, Math.max(0, Number.isFinite(Number(input.tailHold)) ? Number(input.tailHold) : 0.6)), enterEffect: (lyricMotion.EFFECTS.includes(input.enterEffect) ? input.enterEffect : lyricMotion.normalize(input.enterEffect)), exitEffect: (lyricMotion.EFFECTS.includes(input.exitEffect) ? input.exitEffect : lyricMotion.normalize(input.exitEffect)), fadeIn: Math.min(2, Math.max(0, Number.isFinite(Number(input.fadeIn)) ? Number(input.fadeIn) : 0.3)), fadeOut: Math.min(2, Math.max(0, Number.isFinite(Number(input.fadeOut)) ? Number(input.fadeOut) : 0.3)), base: color(input.base, "#ffffff"), fill: color(/^#123bff$/i.test(input.fill) ? "#20bfff" : input.fill, "#20bfff"), outline: color(input.outline, "#101010"), outlineWidth: Number.isFinite(Number(input.outlineWidth)) ? Math.max(0, Math.min(8, Number(input.outlineWidth))) : 3, shadow: input.shadow !== false, gradient: input.gradient === true, gradientColors: ["#b000c8", "#7051d6", "#20a8ec"].map((fallback, i) => {
      var _a;
      return color((_a = input.gradientColors) == null ? void 0 : _a[i], fallback);
    }), size: Math.max(32, Math.min(96, Number(input.size) || 95)), font: typeof input.font === "string" && input.font.trim() && input.font.trim().length <= 60 && !/["'\\<>]/.test(input.font) ? input.font.trim() : "PingFang SC", countdown: input.countdown !== false, sweep: input.sweep !== false, title: String(input.title || "").slice(0, 100), artist: String(input.artist || "").slice(0, 100), staggerMs: Math.max(0, Math.min(80, Number.isFinite(Number(input.staggerMs)) ? Number(input.staggerMs) : 0)), charRandom: input.charRandom === true, hitMs: Math.max(100, Math.min(1000, Number.isFinite(Number(input.hitMs)) ? Number(input.hitMs) : 380)), windowMs: Math.max(100, Math.min(1000, Number.isFinite(Number(input.windowMs)) ? Number(input.windowMs) : 350)), emphasis, titleCards: titleCards.normalize(input) };
  }
  function splitLine(line, wordIndex) {
    if (!line.words || !Number.isInteger(wordIndex) || wordIndex <= 0 || wordIndex >= line.words.length) throw Error("请选择句中一个字词作为下一句开头");
    return [line.words.slice(0, wordIndex), line.words.slice(wordIndex)].map((words) => ({ ...line, text: words.map((w) => w.text).join(""), recognizedText: void 0, words, start: words[0].start, end: words.at(-1).end }));
  }
  function splitWord(line, wordIndex, characterIndex, splitTime) {
    var _a;
    validate([line]);
    const word = (_a = line.words) == null ? void 0 : _a[wordIndex];
    if (!Number.isInteger(wordIndex) || !word) throw Error("请选择要拆开的字词");
    const characters = [...word.text];
    if (!Number.isInteger(characterIndex) || characterIndex <= 0 || characterIndex >= characters.length) throw Error("请选择词组中间的文字分界");
    if (!Number.isFinite(splitTime) || splitTime <= word.start || splitTime >= word.end) throw Error("分界时间必须在这个词组的开始与结束之间，请试听后填写");
    if (Math.round(splitTime * 100) <= Math.round(word.start * 100) || Math.round(splitTime * 100) >= Math.round(word.end * 100)) throw Error("分界过于靠近词组首尾，无法用导出字幕的 10 毫秒精度表示");
    const next = structuredClone(line);
    next.words.splice(
      wordIndex,
      1,
      { ...word, text: characters.slice(0, characterIndex).join(""), end: splitTime },
      { ...word, text: characters.slice(characterIndex).join(""), start: splitTime }
    );
    next.timingSource = "manual-word-split";
    return validate([next])[0];
  }
  function manualTimingTokens(text) {
    const tokens = String(text).match(new RegExp("\\p{Script=Han}|(?:(?!\\p{Script=Han})[\\p{L}\\p{N}])+(?:['’](?:(?!\\p{Script=Han})[\\p{L}\\p{N}])+)*|[^\\p{L}\\p{N}]+", "gu")) || [];
    const result = [];
    let prefix = "";
    for (const token of tokens) {
      if (!/[\p{L}\p{N}]/u.test(token)) {
        if (result.length) result[result.length - 1] += token;
        else prefix += token;
      } else {
        result.push(prefix + token);
        prefix = "";
      }
    }
    if (prefix) result.push(prefix);
    return result;
  }
  function setManualTiming(line, words) {
    validate([line]);
    if (!Array.isArray(words) || words.map((w) => w.text).join("") !== line.text) throw Error("字词必须完整对应原句，不能遗漏或替换歌词");
    const next = { ...structuredClone(line), words: structuredClone(words), timingSource: "manual-aligned" };
    delete next.recognizedText;
    validate([next]);
    if (words.some((w) => Math.round(w.end * 100) <= Math.round(w.start * 100))) throw Error("字词时长不足导出所需的 10 毫秒，请重新校对");
    return next;
  }
  function correctText(line, text) {
    const next = structuredClone(line);
    if (typeof text !== "string" || !text.trim()) throw Error("歌词不能为空");
    if (line.words) {
      const characters = [...text];
      if (characters.length !== [...line.text].length) throw Error("增删字数后不能保留原字词对应关系");
      let offset = 0;
      next.words = line.words.map((word) => {
        const length = [...word.text].length;
        const updated = { ...word, text: characters.slice(offset, offset + length).join("") };
        offset += length;
        return updated;
      });
    }
    next.text = text;
    delete next.recognizedText;
    return validate([next])[0];
  }
  function mergeLines(first, second) {
    if (!second || first.end > second.start) throw Error("只能合并时间不重叠的相邻两句");
    if ((first.liveVisibility || "auto") !== (second.liveVisibility || "auto")) throw Error("两句上屏设置不同，请先统一后再合并");
    if (!first.words && !second.words) return { ...first, end: second.end, text: first.text + second.text, recognizedText: void 0 };
    if (!first.words || !second.words) throw Error("这两句的时间精度不同，不能在合并时丢弃已有字词时间");
    const words = [...first.words, ...second.words];
    return { ...first, end: second.end, text: words.map((w) => w.text).join(""), recognizedText: void 0, words };
  }
  function review(line) {
    var _a;
    const grouped = !!((_a = line.words) == null ? void 0 : _a.some((w) => (w.text.match(new RegExp("\\p{Script=Han}", "gu")) || []).length > 1));
    const short = (line.text.match(new RegExp("\\p{Script=Han}", "gu")) || []).length > 0 && [...line.text].length <= 6;
    return { timing: !line.words ? "sentence" : grouped ? "group" : "word", short };
  }
  function lyricHistory(initial = [], limit = 20) {
    let past = [], future = [], current = structuredClone(validate(initial));
    const copy = () => structuredClone(current);
    return {
      commit(next) {
        const clean = structuredClone(validate(next));
        if (JSON.stringify(clean) === JSON.stringify(current)) return copy();
        past.push(current);
        if (past.length > limit) past.shift();
        current = clean;
        future = [];
        return copy();
      },
      undo() {
        if (past.length) {
          future.push(current);
          current = past.pop();
        }
        return copy();
      },
      redo() {
        if (future.length) {
          past.push(current);
          current = future.pop();
        }
        return copy();
      },
      reset(next) {
        current = structuredClone(validate(next));
        past = [];
        future = [];
        return copy();
      },
      get canUndo() {
        return past.length > 0;
      },
      get canRedo() {
        return future.length > 0;
      }
    };
  }
  function timingSignature(line) {
    const words = (line.words || []).map((w) => `${w.text}@${w.start}-${w.end}`).join("~");
    return `${line.text}|${line.start}|${line.end}|${words}`;
  }
  function manualDisplayEnd(line) {
    var _a;
    const manual = line.displayEnd, last = (_a = line.words) == null ? void 0 : _a.at(-1);
    if (!manual || !Number.isFinite(manual.value) || !last) return null;
    if (manual.signature !== timingSignature(line)) return null;
    if (!(manual.value > line.end)) return null;
    if (manual.value > last.end + 3) return null;
    return manual.value;
  }
  function calibrateDisplayEnd(line, value) {
    var _a;
    validate([line]);
    const last = (_a = line.words) == null ? void 0 : _a.at(-1);
    if (!last) throw Error("本句没有字词时间，请先校对字词时间");
    if (!Number.isFinite(value) || value <= line.end) throw Error("显示结束必须晚于本句结束时间");
    if (value > last.end + 3) throw Error("显示结束最多延至末词结束后3秒，请试听后校准");
    const next = structuredClone(line);
    next.displayEnd = { value, signature: timingSignature(line) };
    return next;
  }
  function vocalDisplayEnd(line) {
    var _a;
    const manual = manualDisplayEnd(line);
    if (manual !== null) return Math.max(line.end, manual);
    const tail = line.vocalTail, last = (_a = line.words) == null ? void 0 : _a.at(-1);
    if (!tail || tail.version !== 1 || tail.method !== "spectral-decay-v1" || !last || tail.text !== line.text || !Number.isFinite(tail.wordEnd) || Math.abs(tail.wordEnd - last.end) > 1e-3 || !Number.isFinite(tail.end) || tail.end <= line.end || tail.end > last.end + 3) return line.end;
    return Math.max(line.end, tail.end);
  }
  function windows(lines, settings = {}) {
    const s = style(settings), hold = Math.max(s.tailHold, s.minTailHold);
    const starts = lines.map((line) => {
      var _a, _b, _c;
      return (_c = (_b = (_a = line.words) == null ? void 0 : _a.find((word) => /[\p{L}\p{N}]/u.test(word.text))) == null ? void 0 : _b.start) != null ? _c : line.start;
    });
    const sungEnds = lines.map((line) => {
      var _a, _b;
      return Math.max(line.end, ((_b = (_a = line.words) == null ? void 0 : _a.at(-1)) == null ? void 0 : _b.end) || line.end);
    });
    const ends = lines.map((line, i) => {
      var _a, _b;
      const target = vocalDisplayEnd(line), natural = (_a = manualDisplayEnd(line)) != null ? _a : target + hold + (s.exitEffect !== "none" ? s.fadeOut : 0);
      const deadline = lines[i + 2] ? Math.min(starts[i + 2], Math.max(target, sungEnds[i] + Math.min(0.35, hold), starts[i + 2] - s.previewLead)) : Infinity;
      return Math.min(Math.max(sungEnds[i], natural), deadline, (_b = s.mediaEnd) != null ? _b : Infinity);
    });
    return lines.map((line, i) => {
      var _a;
      if (i >= 2 && lines[i - 2].end > line.start) throw Error("同一显示行的歌词时间重叠，请调整时间");
      const start = Math.max(0, starts[i] - s.previewLead, i >= 2 ? ends[i - 2] : 0);
      if (start > starts[i]) throw Error("同一显示行的歌词时间重叠，请调整时间");
      return {
        planVersion: 1,
        line,
        sourceIndex: i,
        lane: i % 2,
        start,
        end: ends[i],
        mediaTruncated: ends[i] < sungEnds[i],
        displayStart: start,
        displayEnd: ends[i],
        singStart: starts[i],
        singEnd: sungEnds[i],
        displayEndLimited: ends[i] < vocalDisplayEnd(line),
        previousEnd: ((_a = lines[i - 1]) == null ? void 0 : _a.end) || 0,
        multiline: false,
        layoutY: (i % 2 ? 900 : 720) + s.offsetY
      };
    });
  }
  function renderWindows(lines, settings = {}) {
    const s = {
      ...style(settings),
      ...typeof settings.measureText === "function" ? { measureText: settings.measureText } : {},
      ...settings.displayRanges ? { displayRanges: settings.displayRanges } : {}
    };
    windows(lines, s);
    const projected = lyricLayout.projectLines(lines, s), hold = Math.max(s.tailHold, s.minTailHold);
    const candidates = projected.map((part, cueIndex) => {
      var _a, _b, _c, _d, _e, _f, _g;
      const line = part.line, source = lines[part.sourceIndex];
      const singStart = (_c = (_b = (_a = line.words) == null ? void 0 : _a.find((word) => /[\p{L}\p{N}]/u.test(word.text))) == null ? void 0 : _b.start) != null ? _c : line.start;
      const originalSingEnd = Math.max(line.end, ((_e = (_d = line.words) == null ? void 0 : _d.at(-1)) == null ? void 0 : _e.end) || line.end);
      const next = projected[cueIndex + 1];
      const nextStart = (next == null ? void 0 : next.sourceIndex) === part.sourceIndex ? next.line.start : Infinity;
      const roundedOverlap = originalSingEnd - nextStart;
      const singEnd = roundedOverlap > 0 && roundedOverlap <= 1000001e-9 ? nextStart : originalSingEnd;
      const last = part.fragmentIndex === part.fragmentCount - 1;
      const target = last ? vocalDisplayEnd(source) : line.end;
      const manual = last ? manualDisplayEnd(source) : null;
      const end = Math.min(Math.max(singEnd, manual != null ? manual : target + hold + (s.exitEffect !== "none" ? s.fadeOut : 0)), (_f = s.mediaEnd) != null ? _f : Infinity);
      return {
        ...part,
        cueIndex,
        planVersion: 1,
        projectionVersion: 1,
        start: Math.max(0, singStart - s.previewLead),
        end,
        singStart,
        singEnd,
        ...singEnd !== originalSingEnd ? { displayBoundaryAdjusted: "provider-rounding-tolerance" } : {},
        previousEnd: part.fragmentIndex ? line.start : ((_g = lines[part.sourceIndex - 1]) == null ? void 0 : _g.end) || 0,
        mediaTruncated: end < singEnd,
        displayTarget: target,
        displayEndLimited: end < target
      };
    });
    const ordered = candidates.slice().sort((a, b) => a.singStart - b.singStart || a.cueIndex - b.cueIndex);
    const lanes = [[], []];
    let preferredLane = 0;
    for (const cue of ordered) {
      const available = (lane2) => !lanes[lane2].length || lanes[lane2].at(-1).singEnd <= cue.singStart;
      const lane = available(preferredLane) ? preferredLane : available(1 - preferredLane) ? 1 - preferredLane : -1;
      if (lane < 0) throw Error("同时演唱超过两句歌词，请检查原句时间重叠");
      cue.lane = lane;
      lanes[lane].push(cue);
      preferredLane = 1 - lane;
    }
    for (const lane of lanes) {
      lane.forEach((cue, index) => {
        const next = lane[index + 1];
        if (next) {
          const deadline = Math.min(next.singStart, Math.max(cue.displayTarget, cue.singEnd + Math.min(0.35, hold), next.singStart - s.previewLead));
          cue.end = Math.min(cue.end, deadline);
        }
        cue.start = Math.max(cue.start, index ? lane[index - 1].end : 0);
        cue.displayStart = cue.visibilityStart = cue.start;
        cue.displayEnd = cue.visibilityEnd = cue.end;
        cue.displayEndLimited = cue.end < cue.displayTarget;
        cue.visibilityEndLimited = cue.end < cue.singEnd;
        cue.multiline = false;
        cue.layoutY = (cue.lane ? 900 : 720) + s.offsetY;
      });
    }
    for (let index = 1; index < candidates.length; index++) {
      const previous = candidates[index - 1], next = candidates[index];
      if (previous.sourceIndex !== next.sourceIndex || previous.fragmentIndex + 1 !== next.fragmentIndex || previous.lane !== 1 || next.lane !== 0) continue;
      if (next.singStart < previous.singEnd) {
        next.displayReadingOrder = "preserved-singing-overlap";
        continue;
      }
      const handoff = Math.min(previous.end, next.singStart);
      previous.end = handoff;
      next.start = Math.max(next.start, handoff);
      for (const cue of [previous, next]) {
        cue.displayStart = cue.visibilityStart = cue.start;
        cue.displayEnd = cue.visibilityEnd = cue.end;
        cue.displayEndLimited = cue.end < cue.displayTarget;
        cue.visibilityEndLimited = cue.end < cue.singEnd;
        cue.displayReadingOrder = "same-source-fragment-handoff";
      }
    }
    return ordered.filter((cue) => cue.end > cue.start).sort((a, b) => a.start - b.start || a.cueIndex - b.cueIndex);
  }
  function animationWindow(window) {
    if (!Number.isFinite(window.visibilityStart)) return window;
    return {
      ...window,
      start: window.visibilityStart,
      end: window.visibilityEnd,
      displayStart: window.visibilityStart,
      displayEnd: window.visibilityEnd,
      displayEndLimited: window.visibilityEndLimited
    };
  }
  function animationFrame(window, settings, time2) {
    const timeline = animationWindow(window);
    if (settings.renderMotion) {
      const old = mediaMotion.frame(timeline, settings, time2);
      return { visible: old.visible, alpha: old.alpha, x: 0, y: old.y, scaleX: 1, scaleY: 1, angle: 0 };
    }
    return lyricMotion.frame(timeline, settings, time2);
  }
  function clippedMotionSegments(window, settings) {
    const timeline = animationWindow(window);
    const engine = settings.renderMotion ? mediaMotion : lyricMotion;
    return engine.assSegments(timeline, settings).flatMap((segment) => {
      const start = Math.max(segment.start, window.start), end = Math.min(segment.end, window.end);
      if (end <= start) return [];
      const interpolate = (a, b, time2) => a + (b - a) * (time2 - segment.start) / (segment.end - segment.start);
      if (!settings.renderMotion) {
        const sample = (time2) => Object.fromEntries(Object.keys(segment.from).map((key) => [key, key === "visible" ? true : interpolate(segment.from[key], segment.to[key], time2)]));
        return [{ start, end, from: sample(start), to: sample(end) }];
      }
      return [{
        start,
        end,
        alphaFrom: interpolate(segment.alphaFrom, segment.alphaTo, start),
        alphaTo: interpolate(segment.alphaFrom, segment.alphaTo, end),
        yFrom: interpolate(segment.yFrom, segment.yTo, start),
        yTo: interpolate(segment.yFrom, segment.yTo, end)
      }];
    });
  }
  function renderPlan(lines, settings = {}) {
    validate(lines);
    const snapshot = structuredClone(lines);
    return { version: 1, windows: renderWindows(snapshot, settings) };
  }
  function frameAt(plan, time2) {
    if (!plan || plan.version !== 1 || !Array.isArray(plan.windows)) throw Error("不支持的歌词时间计划");
    if (!Number.isFinite(time2)) throw Error("媒体时间无效");
    return plan.windows.filter((w) => time2 >= w.displayStart && time2 < w.displayEnd).map((w) => {
      const timingSource = w.line.timingSource || "unspecified";
      const words = (w.line.words || []).map((word) => ({
        ...word,
        timingSource: word.timingSource || timingSource,
        progress: progress(word, time2),
        singing: time2 >= word.start && time2 < word.end
      }));
      return {
        ...w,
        timingSource,
        words,
        singing: words.length ? words.some((word) => word.singing) : time2 >= w.singStart && time2 < w.singEnd
      };
    });
  }
  function canSweep(line, settings) {
    return settings.sweep === true;
  }
  function usesSentenceSweep(line, settings) {
    return canSweep(line, settings) && (settings.sweepMode === "uniform" || !Array.isArray(line.words) || !line.words.length);
  }
  function uniformRow(line, widths, index) {
    const total = widths.reduce((sum, width) => sum + width, 0), before = widths.slice(0, index).reduce((sum, width) => sum + width, 0);
    const span = line.end - line.start;
    return { start: line.start + span * before / Math.max(total, 1), end: line.start + span * (before + widths[index]) / Math.max(total, 1) };
  }
  function progress(word, time2) {
    return Math.max(0, Math.min(1, (time2 - word.start) / (word.end - word.start)));
  }
  function feather(width, p) {
    return Math.max(0, Math.min(14, width * p * 2, width * (1 - p) * 2));
  }
  function paintSweep(ctx, { from, to, p, low, high, fill, base, inkFrom = from, inkTo = to, vertical = false }, draw) {
    if (!(p > 0) || !(to > from)) return;
    p = Math.min(1, p);
    const rawEdge = from + (to - from) * p, edge = p === 1 ? inkTo : Math.min(inkTo, rawEdge), soft = feather(to - from, p);
    if (edge <= inkFrom) return;
    const clip = (a, b) => {
      ctx.beginPath();
      if (vertical) ctx.rect(low, a, high - low, b - a);
      else ctx.rect(a, low, b - a, high - low);
      ctx.clip();
    };
    ctx.save();
    clip(inkFrom, edge);
    if (soft > 0 && typeof fill === "string") {
      const color = vertical ? ctx.createLinearGradient(0, rawEdge - soft, 0, rawEdge) : ctx.createLinearGradient(rawEdge - soft, 0, rawEdge, 0);
      color.addColorStop(0, fill);
      color.addColorStop(1, base);
      ctx.fillStyle = color;
      draw();
    } else if (soft > 0) {
      const solid = rawEdge - soft;
      ctx.fillStyle = fill;
      if (solid > inkFrom) {
        ctx.save();
        clip(inkFrom, solid);
        draw();
        ctx.restore();
      }
      for (let i = 0; i < 6; i++) {
        const a = Math.max(inkFrom, solid + soft * i / 6), b = solid + soft * (i + 1) / 6;
        if (b <= a) continue;
        ctx.save();
        clip(a, b);
        ctx.globalAlpha *= 1 - (i + 0.5) / 6;
        draw();
        ctx.restore();
      }
    } else {
      ctx.fillStyle = fill;
      draw();
    }
    ctx.restore();
  }
  function measureRows(ctx, lines, settings = {}) {
    const s = style(settings), measuredStyle = { ...s, measureText(text, size, font) {
      ctx.font = `700 ${size}px "${font}"`;
      return ctx.measureText(text).width;
    } };
    const parts = lyricLayout.projectLines(lines, measuredStyle), planned = renderWindows(lines, measuredStyle);
    return {
      version: 1,
      font: s.font,
      size: s.size,
      projection: { version: 1, signature: lyricLayout.signature(lines), ranges: parts.map((part) => ({ sourceIndex: part.sourceIndex, ...part.sourceRange })) },
      rows: planned.map((w) => {
        const arranged = lyricLayout.layout(w.line, { ...measuredStyle, layoutY: w.layoutY }, w.lane);
        ctx.font = `700 ${arranged.fontSize}px "${s.font}"`;
        return arranged.rows.map((row) => {
          let prefix = "";
          const widths = [0];
          for (const piece of row.pieces) {
            prefix += piece.text;
            widths.push(ctx.measureText(prefix).width);
          }
          const m = ctx.measureText(row.text);
          return { text: row.text, widths, inkLeft: Math.max(0, m.actualBoundingBoxLeft || 0), inkRight: Math.max(m.width, m.actualBoundingBoxRight || 0) };
        });
      })
    };
  }
  function dots(window, time2) {
    var _a, _b;
    const start = Math.max(animationWindow(window).start, ((_a = window.singStart) != null ? _a : window.line.start) - 4);
    const singStart = (_b = window.singStart) != null ? _b : window.line.start;
    if (time2 < start || time2 >= singStart || start === singStart) return 0;
    return Math.ceil(4 * (singStart - time2) / (singStart - start));
  }
  const escape = (text) => String(text).replace(/\\/g, "＼").replace(/{/g, "｛").replace(/}/g, "｝").replace(/ /g, "\\h").replace(/\r/g, "").replace(/\n/g, "\\N");
  function time(seconds) {
    const cs = Math.round(seconds * 100);
    return `${Math.floor(cs / 36e4)}:${String(Math.floor(cs / 6e3) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
  }
  const assColor = (color) => "&H00" + color.slice(5, 7) + color.slice(3, 5) + color.slice(1, 3);
  function normalizeRecognizedNumbers(line) {
    const digits = "零一二三四五六七八九";
    const chinese = (value) => {
      if (value === 1e4) return "一万";
      let result = "";
      const hundreds = Math.floor(value / 100), tens = Math.floor(value % 100 / 10), ones = value % 10;
      if (hundreds) result += digits[hundreds] + "百";
      if (tens) result += (tens === 1 && !hundreds ? "" : digits[tens]) + "十";
      else if (hundreds && ones) result += "零";
      if (ones) result += digits[ones];
      return result || "零";
    };
    const edits = [...line.text.matchAll(/(^|[^\w.＋+－-])(10000|[1-9]\d{0,2})(?=\s*[年岁天月日个次遍颗朵里米分秒万亿])/gu)].map((match) => ({ start: match.index + match[1].length, end: match.index + match[1].length + match[2].length, text: chinese(Number(match[2])) }));
    if (!edits.length) return line;
    if (!line.words) {
      let text = line.text;
      for (const edit of edits.reverse()) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
      return { ...line, text };
    }
    let offset = 0;
    const spans = line.words.map((word) => {
      const start = offset;
      offset += word.text.length;
      return { word, start, end: offset };
    });
    const words = [];
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      const edit = edits.find((item) => item.start === span.start && item.end > span.start);
      if (edit) {
        let last = i;
        while (last + 1 < spans.length && spans[last + 1].end <= edit.end) last++;
        if (spans[last].end === edit.end) {
          words.push({ ...span.word, text: edit.text, end: spans[last].word.end });
          i = last;
          continue;
        }
      }
      let text = span.word.text;
      for (const item of edits.filter((item2) => item2.start >= span.start && item2.end <= span.end).reverse()) {
        text = text.slice(0, item.start - span.start) + item.text + text.slice(item.end - span.start);
      }
      words.push(text === span.word.text ? span.word : { ...span.word, text });
    }
    return { ...line, words, text: words.map((word) => word.text).join("") };
  }
  function splitRepeatedPhrases(lines) {
    const counts = /* @__PURE__ */ new Map();
    for (const line of lines) {
      if (line.segmentationSource === "repeated-phrase" || !line.words || !/^[\p{Script=Han}]{4,8}$/u.test(line.text)) continue;
      counts.set(line.text, (counts.get(line.text) || 0) + 1);
    }
    const phrases = [...counts].filter(([, n]) => n >= 2).map(([text]) => text).sort((a, b) => b.length - a.length);
    if (!phrases.length) return lines;
    return lines.flatMap((line) => {
      if (!line.words || line.words.length < 2) return [line];
      const ends = /* @__PURE__ */ new Map();
      let offset = 0;
      line.words.forEach((word, i) => {
        offset += word.text.length;
        ends.set(offset, i + 1);
      });
      const cuts = /* @__PURE__ */ new Set();
      for (const phrase of phrases) {
        if (line.text === phrase) continue;
        const boundary = line.text.endsWith(phrase) ? line.text.length - phrase.length : line.text.startsWith(phrase) ? phrase.length : -1;
        const index = ends.get(boundary);
        if (!index || index >= line.words.length) continue;
        const other = line.text.endsWith(phrase) ? line.text.slice(0, boundary) : line.text.slice(boundary);
        if ((other.match(new RegExp("\\p{Script=Han}", "gu")) || []).length < 4 || line.words[index].start - line.words[index - 1].end < 0.6 - 1e-9) continue;
        cuts.add(index);
      }
      if (!cuts.size) return [line];
      let from = 0;
      return [...cuts, line.words.length].sort((a, b) => a - b).map((to) => {
        const words = line.words.slice(from, to);
        from = to;
        return { ...line, words, text: words.map((w) => w.text).join(""), recognizedText: void 0, segmentationSource: "repeated-phrase", start: words[0].start, end: to === line.words.length ? line.end : words.at(-1).end };
      });
    });
  }
  function segmentRecognizedLines(lines, { normalizeNumbers = false } = {}) {
    validate(lines);
    const visibleLength = (text) => [...text.replace(/\s+/gu, "")].length;
    function splitAtPauses(line) {
      if (!line.words || line.words.length < 2) return [line];
      const hanCount = (line.text.match(new RegExp("\\p{Script=Han}", "gu")) || []).length;
      const span = line.words.at(-1).end - line.words[0].start;
      if (hanCount <= 14 && span <= 12) return [line];
      const total = visibleLength(line.text);
      let left = 0, at = 0, longest = 0;
      for (let i = 1; i < line.words.length; i++) {
        left += visibleLength(line.words[i - 1].text);
        const gap = line.words[i].start - line.words[i - 1].end;
        if (left >= 4 && total - left >= 4 && gap >= 1.2 - 1e-9 && gap > longest) {
          at = i;
          longest = gap;
        }
      }
      if (!at) return [line];
      return [line.words.slice(0, at), line.words.slice(at)].flatMap((words) => splitAtPauses({
        ...line,
        start: words[0].start,
        end: words.at(-1) === line.words.at(-1) ? line.end : words.at(-1).end,
        text: words.map((word) => word.text).join(""),
        recognizedText: void 0,
        words
      }));
    }
    return validate(splitRepeatedPhrases(lines).flatMap((line) => {
      if (!line.words || !line.recognizedText) return [line];
      const providerTail = ["aliyun-word", "tencent-word"].includes(line.timingSource);
      line = { ...line, start: line.words[0].start, end: providerTail ? line.end : line.words.at(-1).end };
      const phrases = line.recognizedText.split(/[，。！？；,!?;\n]+/u).map((s) => s.trim()).filter(Boolean);
      const compact = (text) => text.replace(/\s+/gu, "");
      if (phrases.length < 2 || compact(phrases.join("")) !== compact(line.text)) return [line];
      const wordEnds = /* @__PURE__ */ new Map();
      let offset = 0;
      line.words.forEach((word, index) => {
        offset += compact(word.text).length;
        wordEnds.set(offset, index + 1);
      });
      const cuts = [];
      offset = 0;
      for (const phrase of phrases) {
        offset += compact(phrase).length;
        if (wordEnds.has(offset)) cuts.push(wordEnds.get(offset));
      }
      if (cuts.length < 2) return [line];
      let from = 0;
      return cuts.map((to) => {
        const words = line.words.slice(from, to);
        from = to;
        return { ...line, start: words[0].start, end: to === line.words.length ? line.end : words.at(-1).end, text: words.map((w) => w.text).join(""), recognizedText: void 0, words };
      });
    }).flatMap(splitAtPauses).map((line) => normalizeNumbers ? normalizeRecognizedNumbers(line) : line));
  }
  function importLyrics(data) {
    var _a;
    if (Array.isArray(data)) return validate(data);
    const result = ((_a = data == null ? void 0 : data.Response) == null ? void 0 : _a.Data) || (data == null ? void 0 : data.Data) || data;
    if (!Array.isArray(result == null ? void 0 : result.ResultDetail)) throw Error("未找到歌词数组或详细时间数据");
    return validate(result.ResultDetail.map((sentence) => {
      var _a2;
      if (!Number.isFinite(sentence.StartMs) || !Number.isFinite(sentence.EndMs)) throw Error("识别结果缺少句子时间");
      const line = { start: sentence.StartMs / 1e3, end: sentence.EndMs / 1e3, text: sentence.FinalSentence, recognizedText: sentence.FinalSentence, timingSource: "tencent-word" };
      if ((_a2 = sentence.Words) == null ? void 0 : _a2.length) {
        line.words = sentence.Words.map((word) => {
          if (!Number.isFinite(word.OffsetStartMs) || !Number.isFinite(word.OffsetEndMs)) throw Error("识别结果缺少词时间，不自动猜测");
          return { text: word.Word, start: (sentence.StartMs + word.OffsetStartMs) / 1e3, end: (sentence.StartMs + word.OffsetEndMs) / 1e3 };
        });
        line.text = line.words.map((w) => w.text).join("");
      }
      return line;
    }));
  }
  function createAss(lines, settings = {}, mask = false, measured) {
    var _a, _b, _c, _d, _e;
    validate(lines);
    const s = style(settings), motionEngine = s.renderMotion ? mediaMotion : lyricMotion;
    if (s.renderMotion && !mediaMotion) throw Error("字幕动画模块未加载");
    if (mask) {
      s.fill = "#ffffff";
      s.base = "#000000";
      s.titleCards = [];
      s.countdown = false;
    } else if (s.gradient) s.fill = s.base;
    let output = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Lyrics,${fontMetrics.assFont(s.font)},${s.size},${assColor(s.fill)},${assColor(s.base)},&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,7,144,144,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
    const event = (start, end, text, layer = 0) => {
      if (end > start) output += `Dialogue: ${layer},${time(start)},${time(end)},Lyrics,,0,0,0,,${mask ? "{\\bord0\\shad0}" : `{\\3c${assColor(s.outline)}&\\bord${s.outlineWidth}\\shad${s.shadow ? 1 : 0}}`}${text}
`;
    };
    for (const card of s.titleCards) for (const row of titleCards.layout(card)) event(card.start, card.end, `{\\an8\\pos(${row.x},${row.y - fontMetrics.assTopOffset(s.font, row.size)})\\fs${fontMetrics.assSize(s.font, row.size)}\\q2\\1c${assColor(s.base)}&\\fad(${Math.round(titleCards.motion(card, s).fadeIn * 1e3)},${Math.round(titleCards.motion(card, s).fadeOut * 1e3)})}${escape(row.text)}`);
    let planStyle = s;
    if (measured == null ? void 0 : measured.projection) {
      if (measured.version !== 1 || measured.font !== s.font || measured.size !== s.size || measured.projection.version !== 1 || measured.projection.signature !== lyricLayout.signature(lines)) throw Error("字体分句测量与当前歌词或字号不一致，请重新导出");
      planStyle = { ...s, displayRanges: measured.projection.ranges };
    }
    const display = renderPlan(lines, planStyle).windows;
    if ((measured == null ? void 0 : measured.projection) && (!Array.isArray(measured.rows) || measured.rows.length !== display.length)) throw Error("字体分句测量与显示时间计划不一致，请重新导出");
    if (display.some((w) => canSweep(w.line, s)) && (!measured || measured.version !== 1 || measured.font !== s.font || measured.size !== s.size || !Array.isArray(measured.rows) || measured.rows.length !== display.length)) throw Error("柔边字幕缺少当前字体测量，请在制作页面重新导出");
    for (const [wi, window] of display.entries()) {
      const { line, lane, start, end } = window;
      const arranged = lyricLayout.layout(line, { ...s, multiline: window.multiline, layoutY: window.layoutY }, lane);
      if (measured == null ? void 0 : measured.projection) {
        const rows = measured.rows[wi];
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0].text !== arranged.rows[0].text || !Array.isArray(rows[0].widths) || rows[0].widths.length !== arranged.rows[0].pieces.length + 1 || rows[0].widths[0] !== 0 || rows[0].widths.some((value, index, array) => !Number.isFinite(value) || value < 0 || index && value < array[index - 1]) || rows[0].widths.at(-1) > arranged.width + 0.01) throw Error("测量显示片段超出固定字号的一排，请重新分句后导出");
      }
      for (const [ri, row] of arranged.rows.entries()) {
        const pos = `\\an${lane ? 9 : 7}\\pos(${row.x},${row.y - fontMetrics.assTopOffset(s.font, arranged.fontSize)})\\fs${fontMetrics.assSize(s.font, arranged.fontSize)}\\q2`;
        const text = `{\\1c${assColor(s.base)}&}${escape(row.text)}`;
        const timeline = animationWindow(window);
        const fadeIn = s.enterEffect === "fade" ? Math.min(s.fadeIn, Math.max(0, window.singStart - timeline.start)) : 0;
        const fadeOut = s.exitEffect === "fade" ? Math.min(s.fadeOut, Math.max(0, timeline.end - line.end)) : 0;
        const motionY = row.y - fontMetrics.assTopOffset(s.font, arranged.fontSize);
        const motionPos = `\\an${lane ? 9 : 7}\\fs${fontMetrics.assSize(s.font, arranged.fontSize)}\\q2`;
        const motionSettings = s;
        for (const segment of clippedMotionSegments(window, motionSettings)) event(segment.start, segment.end, `{${motionPos}${motionEngine.assTags(segment, row.x, motionY)}}${text}`);
        if (canSweep(line, s)) {
          const m = (_a = measured.rows[wi]) == null ? void 0 : _a[ri];
          if (!m || m.text !== row.text || !Array.isArray(m.widths) || m.widths.length !== row.pieces.length + 1 || m.widths[0] !== 0 || m.widths.some((v, i) => !Number.isFinite(v) || v < 0 || v > 32768 || i && v < m.widths[i - 1]) || !Number.isFinite(m.inkLeft) || m.inkLeft < 0 || m.inkLeft > 32768 || !Number.isFinite(m.inkRight) || m.inkRight < m.widths.at(-1) || m.inkRight > 32768) throw Error("柔边字体测量与当前歌词不一致，请重新导出");
          const x = lane ? row.x - m.widths.at(-1) : row.x;
          const uniform = uniformRow(line, measured.rows[wi].map((row2) => row2.widths.at(-1)), ri);
          const units = usesSentenceSweep(line, s) ? [{ ...uniform, from: 0, to: m.widths.at(-1), first: true, last: true }] : line.words ? row.pieces.map((piece, i) => ({ ...piece, from: m.widths[i], to: m.widths[i + 1], first: i === 0, last: i === row.pieces.length - 1 })) : [];
          for (const unit of units) softAss(event, unit, { x, inkLeft: m.inkLeft, inkRight: m.inkRight, pos, text: escape(row.text), window, fadeIn, fadeOut, fill: s.fill, base: s.base, motionSettings: s, motionPos, motionX: row.x, motionY });
          if (!s.renderMotion) {
            const completed = { ...window, start: Math.max(window.start, (_b = window.singEnd) != null ? _b : line.end) };
            for (const segment of clippedMotionSegments(completed, motionSettings)) event(segment.start, segment.end, `{${motionPos}${motionEngine.assTags(segment, row.x, motionY)}\\bord0\\shad0\\1c${assColor(s.fill)}&}${escape(row.text)}`, 1);
          }
        }
      }
      if (s.countdown && window.singStart - window.previousEnd >= 4) {
        const from = Math.max(animationWindow(window).start, window.singStart - 4), step = (window.singStart - from) / 4;
        const firstRow = (measured == null ? void 0 : measured.version) === 1 && measured.font === s.font && measured.size === s.size ? (_d = (_c = measured.rows) == null ? void 0 : _c[wi]) == null ? void 0 : _d[0] : null;
        const measuredWidth = (firstRow == null ? void 0 : firstRow.text) === arranged.rows[0].text ? (_e = firstRow.widths) == null ? void 0 : _e.at(-1) : null;
        const firstWidth = Number.isFinite(measuredWidth) && measuredWidth >= 0 && measuredWidth <= 32768 ? measuredWidth : arranged.rows[0].width;
        const dotX = arranged.align === "right" ? arranged.x - firstWidth : arranged.x;
        for (let i = 0; i < 4; i++) event(Math.max(start, from + step * i), Math.min(end, from + step * (i + 1)), `{\\an7\\pos(${dotX},${arranged.y - 60 - fontMetrics.assTopOffset(s.font, 36)})\\fs${fontMetrics.assSize(s.font, 36)}\\1c${assColor(s.fill)}&}${"● ".repeat(4 - i).trim()}`);
      }
    }
    return output;
  }
  function softAss(event, unit, value) {
    var _a;
    const width = unit.to - unit.from;
    if (!(width > 0)) return;
    const { x, pos, text, window: w, fill, base } = value, from = x + unit.from, timeline = animationWindow(w);
    const motion = ((_a = value.motionSettings) == null ? void 0 : _a.renderMotion) ? mediaMotion : lyricMotion;
    const motionPhases = motion.phases(timeline, value.motionSettings);
    const fadeIn = motionPhases.fadeIn, fadeOut = motionPhases.fadeOut;
    const left = unit.first ? x - value.inkLeft : from, right = unit.last ? x + value.inkRight : x + unit.to;
    const opacity = (t) => motion ? motion.frame(timeline, value.motionSettings, t).alpha : Math.min(1, fadeIn ? Math.max(0, (t - timeline.start) / fadeIn) : 1, fadeOut ? Math.max(0, (timeline.end - t) / fadeOut) : 1);
    const alpha = (t) => Math.round(255 * (1 - opacity(t))).toString(16).padStart(2, "0");
    const clip = (a, b) => `\\clip(${a.toFixed(3)},0,${b.toFixed(3)},1080)`;
    const emit = (a, b, fill2, l0, r0, l1 = l0, r1 = r0) => {
      var _a2, _b, _c;
      if (!((_a2 = value.motionSettings) == null ? void 0 : _a2.renderMotion)) b = Math.min(b, (_b = w.singEnd) != null ? _b : w.line.end);
      if (b <= a || Math.max(r0 - l0, r1 - l1) <= 0) return;
      const first = motion.frame(timeline, value.motionSettings, a), last = motion.frame(timeline, value.motionSettings, b);
      if (b === timeline.end && !motionPhases.fadeOut) last.alpha = 1;
      const segment = ((_c = value.motionSettings) == null ? void 0 : _c.renderMotion) ? { start: a, end: b, alphaFrom: first.alpha, alphaTo: last.alpha, yFrom: first.y, yTo: last.y } : { start: a, end: b, from: first, to: last };
      const moving = motion.assTags(segment, value.motionX, value.motionY);
      if (moving) event(a, b, `{${value.motionPos}${moving}\\bord0\\shad0\\1c${assColor(fill2)}&${clip(l0, r0)}\\t(0,${Math.round((b - a) * 1e3)},${clip(l1, r1)})}${text}`, 1);
      else event(a, b, `{${pos}\\bord0\\shad0\\1c${assColor(fill2)}&\\alpha&H${alpha(a)}&${clip(l0, r0)}\\t(0,${Math.round((b - a) * 1e3)},${clip(l1, r1)})\\t(0,${Math.round((b - a) * 1e3)},\\alpha&H${alpha(b)}&)}${text}`, 1);
    };
    const complete = Math.max(w.start, unit.end);
    if (complete < w.end) {
      const splits = [complete, w.end];
      if (fadeOut && timeline.end - fadeOut > complete && timeline.end - fadeOut < w.end) splits.splice(1, 0, timeline.end - fadeOut);
      for (let i = 1; i < splits.length; i++) emit(splits[i - 1], splits[i], fill, left, right);
    }
    const low = Math.max(w.start, unit.start), high = Math.min(w.end, unit.end);
    if (high <= low) return;
    const q = Math.min(0.5, 7 / width), phases = q === 0.5 ? [[0, 0.5, 2, 0], [0.5, 1, -2, 2]] : [[0, q, 2, 0], [q, 1 - q, 0, 14 / width], [1 - q, 1, -2, 2]];
    const points = /* @__PURE__ */ new Set([low, high]);
    for (const [a, b, slope, offset] of phases) {
      for (const p of [a, b]) {
        const t = unit.start + (unit.end - unit.start) * p;
        if (t > low && t < high) points.add(t);
      }
      for (let band = 0; band <= 6; band++) {
        const r = band / 6, denom = 1 - r * slope;
        if (Math.abs(denom) < 1e-9) continue;
        const p = ((left - from) / width + r * offset) / denom, t = unit.start + (unit.end - unit.start) * p;
        if (p > a && p < b && t > low && t < high) points.add(t);
      }
    }
    if (fadeIn && timeline.start + fadeIn > low && timeline.start + fadeIn < high) points.add(timeline.start + fadeIn);
    if (fadeOut && timeline.end - fadeOut > low && timeline.end - fadeOut < high) points.add(timeline.end - fadeOut);
    const times = [...new Set([...points].map((t) => Math.round(t * 100) / 100))].sort((a, b) => a - b);
    const edge = (t, r) => Math.max(left, from + width * progress(unit, t) - r * feather(width, progress(unit, t)));
    const mix = (p) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(fill.slice(i, i + 2), 16) * (1 - p) + parseInt(base.slice(i, i + 2), 16) * p).toString(16).padStart(2, "0")).join("");
    for (let i = 1; i < times.length; i++) {
      const a = times[i - 1], b = times[i];
      emit(a, b, fill, left, edge(a, 1), left, edge(b, 1));
      for (let band = 0; band < 6; band++) emit(a, b, mix((band + 0.5) / 6), edge(a, 1 - band / 6), edge(a, 1 - (band + 1) / 6), edge(b, 1 - band / 6), edge(b, 1 - (band + 1) / 6));
    }
  }
  return { fonts, validate, style, windows, renderWindows, renderPlan, frameAt, vocalDisplayEnd, animationWindow, animationFrame, applyMotion: lyricMotion.apply, timingSignature, manualDisplayEnd, calibrateDisplayEnd, canSweep, usesSentenceSweep, uniformRow, progress, feather, paintSweep, measureRows, dots, createAss, layout: lyricLayout.layout, projectDisplay: lyricLayout.projectLines, textFragments: lyricLayout.textFragments, layoutRevision: lyricLayout.measurementRevision, layoutSignature: lyricLayout.signature, liveDisplayPolicy: lyricLayout.liveDisplayPolicy, liveDisplayLines: lyricLayout.liveDisplayLines, needsWrap: lyricLayout.needsWrap, importLyrics, segmentRecognizedLines, splitLine, splitWord, manualTimingTokens, setManualTiming, correctText, mergeLines, review, lyricHistory };
});

/* ===== lyric-gradient.js ===== */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FanyuLyricGradient = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  const axis = [144, 990, 1776, 720];
  function canvasFill(ctx, colors) {
    const fill = ctx.createLinearGradient(...axis);
    colors.forEach((color, i) => fill.addColorStop(i / 2, color));
    return fill;
  }
  function rgbAt(x, y, colors) {
    const dx = axis[2] - axis[0], dy = axis[3] - axis[1];
    const t = Math.max(0, Math.min(1, ((x - axis[0]) * dx + (y - axis[1]) * dy) / (dx * dx + dy * dy))) * 2;
    const i = Math.min(1, Math.floor(t)), f = t - i;
    return [1, 3, 5].map((offset) => Math.round(parseInt(colors[i].slice(offset, offset + 2), 16) * (1 - f) + parseInt(colors[i + 1].slice(offset, offset + 2), 16) * f));
  }
  function ppm(colors) {
    const width = 1920, height = 1080, header = Buffer.from(`P6
${width} ${height}
255
`);
    const data = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const rgb = rgbAt(x, y, colors), index = (y * width + x) * 3;
      data[index] = rgb[0];
      data[index + 1] = rgb[1];
      data[index + 2] = rgb[2];
    }
    return Buffer.concat([header, data]);
  }
  return { canvasFill, rgbAt, ppm };
});

/* ===== lyric-preview.js ===== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./karaoke'), require('./lyric-gradient'),require('../jc001-f-render/media-motion'));
  else root.FanyuLyricPreview = factory(root.FanyuKaraoke, root.FanyuLyricGradient,root.FanyuMediaMotion);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (ktv, gradient, motion) {
  'use strict';
  const windowCache = new WeakMap(), layoutCache = new WeakMap(), textureCache = new WeakMap();
  function paint(canvas, lines, settings = {}, time, displayWindows) {
    let ctx = canvas.getContext('2d');
    const output = ctx, s = ktv.style(settings);
    const fx = typeof module === 'object' && module.exports ? require('./lyric-motion') : FanyuLyricMotion;
    const textured = !s.renderMotion && [s.enterEffect,s.exitEffect].some(id=>fx.ids.indexOf(id)===-1);
    let texture;
    if(textured){
      texture=textureCache.get(canvas);
      if(!texture){const source=document.createElement('canvas'),target=document.createElement('canvas');source.width=1920;source.height=1080;texture={source,target,renderer:fx.createRenderer(target)};textureCache.set(canvas,texture);}
    }
    ctx.clearRect(0, 0, 1920, 1080);
    const measuredStyle = {...s,measureText(text,size,font){ctx.font=`700 ${size}px \"${font}\"`;return ctx.measureText(text).width;}};
    const fontRevision = ktv.layoutRevision?.() || 0;
    const sourceSignature = ktv.layoutSignature?.(lines) ?? null;
    const timingKey = JSON.stringify([fontRevision,s.size,s.font,s.offsetY,s.minTailHold,s.previewLead,s.tailHold,s.exitEffect,s.fadeOut,s.holdCompleted,s.mediaEnd]);
    if (!displayWindows && (windowCache.get(lines)?.key !== timingKey || windowCache.get(lines)?.signature !== sourceSignature)) windowCache.set(lines, {key:timingKey,signature:sourceSignature, windows:ktv.renderWindows(lines,measuredStyle)});
    const planned = displayWindows ? displayWindows.map(w=>({...w,line:w.line||w.cue,start:w.displayStart??w.start,end:w.displayEnd??w.end})) : windowCache.get(lines).windows;
    const visible = planned.filter(window => time >= (window.displayStart??window.start) && time < (window.displayEnd??window.end));
    canvas.setAttribute('aria-label', visible.map(window => window.line.text).join(' / ') || '当前没有歌词');
    const boxes = [];
    for (const window of visible) {
      let motionFrame = null, useTexture = false;
      if (textured) {
        motionFrame = fx.resolveLyricMotion(time, {
          appearanceStart: window.visibilityStart ?? window.displayStart ?? window.start,
          visibleEnd: window.visibilityEnd ?? window.displayEnd ?? window.end,
          fadeInDuration: s.fadeIn,
          fadeOutDuration: s.fadeOut
        }, { entranceEffect: s.enterEffect, exitEffect: s.exitEffect });
        if (motionFrame.visibility <= 0) continue;
        useTexture = motionFrame.visibility < 1 && motionFrame.effectID !== 'identity' && motionFrame.effectID !== 'none';
      }
      ctx = useTexture ? texture.source.getContext('2d') : output;
      if (useTexture) ctx.clearRect(0, 0, 1920, 1080);
      ctx.save();
      const animation = ktv.animationFrame(window,s,time);
      const key = `${fontRevision}:${window.multiline}:${s.size}:${s.font}:${window.lane}:${s.offsetX}:${s.offsetY}:${window.layoutY}`;
      let cached = layoutCache.get(window.line);
      if (!cached || cached.key !== key || cached.signature !== sourceSignature) {
        cached = { key,signature:sourceSignature, layout: ktv.layout(window.line, {...measuredStyle,multiline:false,layoutY:window.layoutY}, window.lane) };
        layoutCache.set(window.line, cached);
      }
      const layout = cached.layout;
      if(!textured) ktv.applyMotion(ctx,animation,layout.x,layout.y);
      // Autosplit isolates an oversized grapheme; clip only that row, never abort the song.
      if(layout.overflow){ctx.beginPath();ctx.rect(layout.align==='right'?layout.x-layout.width:layout.x,0,layout.width,1080);ctx.clip();}
      ctx.font = `700 ${layout.fontSize}px "${s.font}"`;
      ctx.textBaseline = 'top'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
      ctx.lineWidth = s.outlineWidth * 2; ctx.strokeStyle = s.outline;
      ctx.shadowColor = s.shadow ? '#00000080' : 'transparent'; ctx.shadowOffsetX = s.shadow ? 1 : 0; ctx.shadowOffsetY = s.shadow ? 1 : 0;
      const rowWidths = layout.rows.map(row => ctx.measureText(row.text).width);
      for (const [ri, row] of layout.rows.entries()) {
        const metrics = ctx.measureText(row.text), measuredWidth = metrics.width;
        const x = layout.align === 'right' ? layout.x - measuredWidth : layout.x;
        const inkLeft = x - Math.max(0, Number(metrics.actualBoundingBoxLeft) || 0);
        const inkRight = x + Math.max(measuredWidth, Number(metrics.actualBoundingBoxRight) || 0);
        const y = layout.y + ri * layout.lineHeight;
        // Font descenders may extend beyond the nominal line height (g, y,
        // italic faces). Only crop horizontally for sweeping, never the glyph.
        const clipTop = y - Math.max(6, Number(metrics.actualBoundingBoxAscent) + 2 || 0);
        const clipBottom = y + Math.max(layout.lineHeight + 6, Number(metrics.actualBoundingBoxDescent) + 2 || 0);
        // Paint the complete opaque glyph over its outline. CSS transparent
        // background-clipped text with text-stroke exposes internal glyph seams.
        if (s.outlineWidth > 0) ctx.strokeText(row.text, x, y);
        ctx.fillStyle = s.base; ctx.fillText(row.text, x, y);
        // Follow uses genuine word clocks when available. Otherwise sweep the
        // complete sentence duration, without manufacturing word timestamps.
        if (ktv.usesSentenceSweep(window.line,s)) {
          const unit = ktv.uniformRow(window.line,rowWidths,ri);
          const progress = ktv.progress(unit,time);
          if (progress > 0) {
            ctx.save(); ctx.shadowColor='transparent';
            ktv.paintSweep(ctx,{from:x,to:x+measuredWidth,p:progress,low:clipTop,high:clipBottom,inkFrom:inkLeft,inkTo:inkRight,fill:s.gradient?gradient.canvasFill(ctx,s.gradientColors):s.fill,base:s.base},()=>ctx.fillText(row.text,x,y)); ctx.restore();
          }
        } else if (ktv.canSweep(window.line,s) && window.line.words) {
          let prefix = '';
          for (const piece of row.pieces) {
            const from = ctx.measureText(prefix).width;
            prefix += piece.text;
            const width = ctx.measureText(prefix).width - from;
            const progress = ktv.progress(window.line.words[piece.wordIndex], time);
            if (progress <= 0 || width <= 0) continue;
            ctx.save();
            const left = from === 0 ? inkLeft : x + from;
            ctx.shadowColor = 'transparent';
            ktv.paintSweep(ctx,{from:x+from,to:x+from+width,p:progress,low:clipTop,high:clipBottom,inkFrom:left,inkTo:prefix===row.text?inkRight:x+from+width,fill:s.gradient?gradient.canvasFill(ctx,s.gradientColors):s.fill,base:s.base},()=>ctx.fillText(row.text,x,y)); ctx.restore();
          }
        }
        boxes.push({ text: row.text, lane: window.lane, x, y, width: measuredWidth, height: layout.lineHeight, scaled: layout.scaled, needsReview: layout.needsReview });
      }
      if(useTexture){
        ctx.restore();
        texture.renderer.draw(texture.source,motionFrame);
        ctx=output;ctx.drawImage(texture.target,0,0);ctx.save();
      }
      const index = lines.indexOf(window.line);
      const count = s.countdown && window.singStart - window.previousEnd >= 4 ? ktv.dots(window, time) : 0;
      if (count) {
        ctx.font = `700 ${layout.fontSize}px "${s.font}"`;
        const x = layout.align === 'right' ? layout.x - ctx.measureText(layout.rows[0].text).width : layout.x;
        const y = layout.y - 60;
        ctx.font = `700 36px "${s.font}"`; ctx.fillStyle = s.gradient ? s.base : s.fill;
        ctx.strokeText('● '.repeat(count).trim(), x, y);
        ctx.fillText('● '.repeat(count).trim(), x, y);
      }
      ctx.restore();
    }
    return boxes;
  }
  return { paint };
});

/* ===== live-style.js ===== */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./karaoke"));
  else root.FanyuLiveStyle = factory(root.FanyuKaraoke);
})(typeof globalThis !== "undefined" ? globalThis : this, function(karaoke) {
  "use strict";
  const keys = ["font", "size", "base", "fill", "outline", "outlineWidth", "shadow", "gradient", "gradientColors", "offsetX", "offsetY", "position", "sweep", "sweepMode", "enterEffect", "exitEffect", "fadeIn", "fadeOut", "tailHold", "previewLead", "minTailHold", "staggerMs", "charRandom", "hitMs", "windowMs", "emphasis"];
  function normalize(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) return {};
    const safe = karaoke.style(input), result = {};
    for (const key of keys) if (Object.hasOwn(input, key)) result[key] = safe[key];
    return result;
  }
  function apply(original, preferences) {
    const current = normalize(preferences == null ? void 0 : preferences.style), merged = { ...original, ...current };
    if (!Object.hasOwn(current, "sweepMode")) merged.sweepMode = "uniform";
    if (Object.hasOwn(current, "enterEffect") || Object.hasOwn(current, "exitEffect")) delete merged.renderMotion;
    return karaoke.style(merged);
  }
  function shift(style, dx, dy) {
    return { offsetX: Math.round(Math.max(-144, Math.min(144, (Number(style.offsetX) || 0) + dx))), offsetY: Math.round(Math.max(-600, Math.min(60, (Number(style.offsetY) || 0) + dy))) };
  }
  function positionY(style, halfHeight, fallback) {
    const offsets = { top: -580, middle: -300, bottom: 0 };
    if (!Object.hasOwn(offsets, style.position)) return fallback;
    // Keep an 80px slot for the next lyric even before it appears, so the group never jumps.
    const anchor = style.position === "top" ? 70 + halfHeight : style.position === "bottom" ? 930 - halfHeight : 500;
    return Math.max(70 + halfHeight, Math.min(930 - halfHeight, anchor + style.offsetY - offsets[style.position]));
  }
  return { normalize, apply, shift, positionY, fonts: karaoke.fonts, windows: karaoke.windows, needsWrap: karaoke.needsWrap, progress: karaoke.progress, paintSweep: karaoke.paintSweep };
});

/* ===== live-templates.js ===== */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./live-style"), require("./karaoke"));
  else root.FanyuLiveTemplates = factory(root.FanyuLiveStyle, root.FanyuKaraoke);
})(typeof globalThis !== "undefined" ? globalThis : this, function(styleCore, karaoke) {
  "use strict";
  const presets = [
    ["inkEcho", "墨韵重影", "酒红叠影 · 书写质感", "Kaiti SC"],
    ["moonWrite", "手写留白", "轻柔浮动 · 单句留白", "Kaiti SC"],
    ["redAccent", "红白咏唱", "白字红扫 · 逐字强调", "PingFang SC"],
    ["blueLabel", "蓝调字卡", "浅蓝线条 · 简洁字卡", "PingFang SC"],
    ["pinkStory", "粉线叙事", "粉色首字 · 细线装饰", "Songti SC"],
    ["neonTilt", "霓虹斜体", "倾斜字阵 · 青绿光晕", "PingFang SC"],
    ["twinVertical", "双列竖排", "两列错落 · 汉字竖排", "Kaiti SC"],
    ["greenMatrix", "绿光字阵", "上下重影 · 绿色扫色", "PingFang SC"],
    ["chromeDepth", "镭银立体", "金属切面 · 层叠纵深", "PingFang SC"],
    ["goldFrame", "黑金铭牌", "金线字框 · 光泽流动", "Songti SC"],
    ["prismStack", "棱镜叠层", "折射色层 · 锐利主字", "PingFang SC"],
    ["laserBracket", "激光矩阵", "四角锁定 · 光标巡游", "PingFang SC"],
    ["posterImpact", "燃点海报", "斜切色带 · 歌句重落", "PingFang SC"],
    ["orbitRing", "星轨环幕", "双环环绕 · 字场聚焦", "PingFang SC"],
    ["splitWings", "双翼字阵", "对称光翼 · 中轴展开", "PingFang SC"],
    ["outlineEcho", "轮廓回响", "空心字墙 · 实字领唱", "PingFang SC"]
  ].map(([id, name, description, font]) => ({ id, name, description, font, group: "模板" }));
  presets.length = 0;
  const curated = [];
  const lyricFx = [
    ["fxPulse", "电音脉冲", "歌词特效·样片 · 句初砰跳 · 脉冲楔", "PingFang SC"],
    ["fxNeonMarquee", "霓虹跑马", "歌词特效·样片 · 沿边光带跑（光带跑，非字跑）", "PingFang SC"],
    ["fxGlassShatter", "玻璃碎裂", "歌词特效·样片 · 字砸屏 · 碎面外崩", "PingFang SC"],
    ["fxParticleAssemble", "粒子拼装", "歌词特效·精修 · 500ms 旋涡汇聚 · 落定闪光", "PingFang SC"],
    ["fxColorGlitch", "彩色故障", "歌词特效·样片 · RGB错位 0.35s归位", "PingFang SC"]
  ].map(([id, name, description, font]) => ({ id, name, description, font, group: "歌词特效" }));
  const lyricFxA = [
    ["fxMercury", "液态水银", "歌词特效·扩容 · 金属流光狂扫 · 换句弹一下", "PingFang SC"],
    ["fxMetroRun", "地铁跑字", "歌词特效·扩容 · 线路冲入 · 站点亮点", "PingFang SC"],
    ["fxLaserEtch", "激光刻字", "歌词特效·扩容 · 细线扫刻 · 字随进度显", "PingFang SC"],
    ["fxBarSlam", "爆裂字幕条", "歌词特效·扩容 · 粗条砸入 · hit抖动", "PingFang SC"],
    ["fxSupernova", "超新星", "歌词特效·扩容 · 中心爆开 · 光环外扩", "PingFang SC"]
  ].map(([id, name, description, font]) => ({ id, name, description, font, group: "歌词特效·扩容" }));
  const lyricFxB = [
    ["fxLaserSlash", "镭射刀光", "歌词特效·精修 · 双刀斜切 · 刀锋火花合拢", "PingFang SC"],
    ["fxMirrorBounce", "镜面反弹", "歌词特效·扩容 · 镜像对撞 · 外弹淡出", "PingFang SC"],
    ["fxHeatWave", "热浪扭曲", "歌词特效·精修 · 升温入场 · 曦流热气扭曲", "PingFang SC"],
    ["fxSpotFollow", "聚光追光", "歌词特效·精修 · 追光随扫色 · 光束浮尘", "PingFang SC"],
    ["fxHoloFloat", "全息悬浮", "歌词特效·精修 · 投影基座 · 扫描故障悬浮", "PingFang SC"]
  ].map(([id, name, description, font]) => ({ id, name, description, font, group: "歌词特效·精修" }));
  const lyricFxC = [
    ["fxFireRain", "火焰字雨", "歌词特效·精修 · 火雨落定 · 落地火星飞溅", "PingFang SC"],
    ["fxInkBurst", "水墨炸开", "歌词特效·精修 · 墨滴坠入 · 墨浪晕开显字", "PingFang SC"],
    ["fxStarBarrage", "星爆弹幕", "歌词特效·精修 · 星光飞入 · 聚字持续闪烁", "PingFang SC"],
    ["fxThunderFlash", "雷暴闪字", "歌词特效·精修 · 多道闪电 · 频闪落定", "PingFang SC"],
    ["fxTornadoColumn", "龙卷字柱", "歌词特效·精修 · 金龙盘柱 · 气旋环绕显字", "PingFang SC"]
  ].map(([id, name, description, font]) => ({ id, name, description, font, group: "歌词特效·精修" }));
  const clubTemplates = [
    ["club_fs_aurora_wall", "满屏流动词墙", "流动极光 · 满屏五句瀑布", "PingFang SC", "剪映满屏"],
    ["club_fs_vinyl_stage", "全屏黑胶唱片", "巨幕黑胶 · 频谱环 + 滚动词", "PingFang SC", "剪映满屏"],
    ["club_fs_kinetic_cam", "运镜冲击大字", "推拉倾镜 · 巨字水印爆燃", "Heiti SC", "剪映满屏"],
    ["club_fs_ripple_flow", "双色水波流光", "丝绸水波 · 错落拆分星芒", "PingFang SC", "剪映满屏"],
    ["club_fs_guochao_scroll", "国潮水墨满屏", "流云远山 · 多列竖排金墨", "Kaiti SC", "剪映满屏"],
    ["club_fs_cyber_matrix", "赛博霓虹全屏", "透视网格 · 上下频谱电音场", "PingFang SC", "剪映满屏"],
    ["club_fs_hk_neon_street", "港风霓虹满屏", "复古灯牌 · 王家卫电影霓虹", "PingFang TC", "剪映满屏"],
    ["club_fs_pop_stickers", "潮牌气泡卡点", "逐词贴纸 · 弹跳色块满屏", "Heiti SC", "剪映满屏"],
    ["club_fs_cinema_widescreen", "电影剧照宽屏", "丁达尔光 · 2.39:1 宽银幕", "Songti SC", "剪映满屏"],
    ["club_fs_starry_dream", "浪漫星河情书", "流星银河 · 樱粉流光星芒", "Songti SC", "剪映满屏"],
    ["club_cyber_spectrum", "赛博霓虹频谱", "双色频谱 · 电音扫字", "PingFang SC", "电音爆款"],
    ["club_gold_3d", "3D 鎏金舞台", "立体鎏金 · 流光金粉", "PingFang SC", "夜店奢华"],
    ["club_jianying_impact", "剪映爆款冲击大字", "弹跳色块 · 逐词强调", "Heiti SC", "剪映同款"],
    ["club_guochao_ink", "国潮竖排金墨", "竖排金墨 · 朱红印章", "Kaiti SC", "国潮氛围"],
    ["club_hk_neon", "港风复古霓虹灯牌", "双管霓虹 · 呼吸灯牌", "PingFang TC", "复古港风"],
    ["club_aurora_glass", "极光毛玻璃歌词卡", "极光流边 · 透视字卡", "PingFang SC", "高级质感"],
    ["club_flame_drop", "烈焰燃爆卡点", "烈焰渐变 · 飞溅火星", "Heiti SC", "高燃蹦迪"],
    ["club_laser_glitch", "电音激光故障风", "扫射激光 · 色差故障", "PingFang SC", "蹦迪电音"],
    ["club_ktv_spark", "KTV 炫彩星火扫字", "炫彩扫字 · 星火跟随", "PingFang SC", "K歌必选"],
    ["club_cinema_epic", "电影史诗宽屏", "香槟金字 · 宽屏光晕", "Songti SC", "抒情大气"]
  ].map(function(item) {
    return { id: item[0], name: item[1], description: item[2], font: item[3], tag: item[4], group: "炫酷动感大模板", isClubTemplate: true, isFullscreenJianying: item[0].indexOf("club_fs_") === 0 };
  });
  const clubDefaults = {
    club_fs_aurora_wall: { font: "PingFang SC", base: "#d6e4ff", fill: "#67f5ff" },
    club_fs_vinyl_stage: { font: "PingFang SC", base: "#e6dcd5", fill: "#ff8c5a" },
    club_fs_kinetic_cam: { font: "Heiti SC", base: "#ffffff", fill: "#d9ff3b" },
    club_fs_ripple_flow: { font: "PingFang SC", base: "#e0f2fe", fill: "#f472ff" },
    club_fs_guochao_scroll: { font: "Kaiti SC", base: "#e8dcc4", fill: "#f5c451" },
    club_fs_cyber_matrix: { font: "PingFang SC", base: "#d8f8ff", fill: "#00f5ff" },
    club_fs_hk_neon_street: { font: "PingFang TC", base: "#fff1f5", fill: "#ff3366" },
    club_fs_pop_stickers: { font: "Heiti SC", base: "#ffffff", fill: "#fde047" },
    club_fs_cinema_widescreen: { font: "Songti SC", base: "#e7dec8", fill: "#f3cb73" },
    club_fs_starry_dream: { font: "Songti SC", base: "#ffe8f4", fill: "#ff7ac6" },
    club_cyber_spectrum: { font: "PingFang SC", base: "#d6f7ff", fill: "#00f5ff" },
    club_gold_3d: { font: "PingFang SC", base: "#f6e7c1", fill: "#f7c954" },
    club_jianying_impact: { font: "Heiti SC", base: "#ffffff", fill: "#d9ff3b" },
    club_guochao_ink: { font: "Kaiti SC", base: "#f5edda", fill: "#f3c65f" },
    club_hk_neon: { font: "PingFang TC", base: "#ffe8f5", fill: "#ff2e93" },
    club_aurora_glass: { font: "PingFang SC", base: "#edf4ff", fill: "#4ff2ff" },
    club_flame_drop: { font: "Heiti SC", base: "#fff0d8", fill: "#ff6b1a" },
    club_laser_glitch: { font: "PingFang SC", base: "#f2f8ff", fill: "#38f3ff" },
    club_ktv_spark: { font: "PingFang SC", base: "#ffffff", fill: "#ffe44d" },
    club_cinema_epic: { font: "Songti SC", base: "#efe4cc", fill: "#e8c474" }
  };
  curated.push(...clubTemplates, ...lyricFx, ...lyricFxA, ...lyricFxB, ...lyricFxC);
  presets.push(...curated);
  const fxFill = { fxPulse: "#ff2d6a", fxNeonMarquee: "#ff4ad8", fxGlassShatter: "#7cd9ef", fxParticleAssemble: "#c4b0ff", fxColorGlitch: "#45e5ff", fxMercury: "#9bdfff", fxMetroRun: "#7cf5ff", fxLaserEtch: "#63ffd2", fxBarSlam: "#ff7a3d", fxSupernova: "#ffb020", fxLaserSlash: "#55ffd4", fxMirrorBounce: "#b5bbff", fxHeatWave: "#ff9b6a", fxSpotFollow: "#ffe24a", fxHoloFloat: "#76ffe2", fxFireRain: "#ff5a1f", fxInkBurst: "#da4058", fxStarBarrage: "#ff7655", fxThunderFlash: "#b0c4ff", fxTornadoColumn: "#e9c77f" };
  const fxBase = { fxNeonMarquee: "#e8fff8", fxGlassShatter: "#f7fbff", fxMercury: "#e8eef5", fxLaserEtch: "#f5ffff", fxMirrorBounce: "#f5f0ff", fxHeatWave: "#ffede0", fxSpotFollow: "#fff4d6", fxHoloFloat: "#b8fff5", fxFireRain: "#ffe7c2", fxInkBurst: "#f3efe6", fxStarBarrage: "#fff8e7", fxThunderFlash: "#ffffff", fxTornadoColumn: "#fff8e7" };
  const hash = (n) => {
    const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const timing = /* @__PURE__ */ new WeakMap();
  const fontRequests = /* @__PURE__ */ new Set();
  const wordSegments = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
  const stageRows = /* @__PURE__ */ new WeakMap();
  let stageForeground;
  function foregroundRows(ctx, rows, font, size, style) {
    var _a;
    if (typeof document === "undefined" || typeof ctx.drawImage !== "function") return null;
    const key = JSON.stringify([rows, font, size, style.base, style.outline, style.outlineWidth, style.shadow, (_a = document.fonts) == null ? void 0 : _a.check(`700 ${size}px "${font}"`)]);
    if ((stageForeground == null ? void 0 : stageForeground.key) === key) return stageForeground.images;
    const images = rows.map((text) => {
      const pad = Math.ceil(style.outlineWidth * 2 + 8), canvas = document.createElement("canvas");
      canvas.width = Math.ceil(ctx.measureText(text).width + pad * 2);
      canvas.height = Math.ceil(size * 2 + pad * 2);
      const c = canvas.getContext("2d");
      c.font = `700 ${size}px "${font}"`;
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.lineJoin = "round";
      c.fillStyle = style.base;
      c.strokeStyle = style.outline;
      c.lineWidth = style.outlineWidth * 2;
      if (style.shadow) {
        c.shadowColor = "#000000";
        c.shadowOffsetY = 3;
      }
      if (style.outlineWidth) c.strokeText(text, canvas.width / 2, canvas.height / 2);
      c.fillText(text, canvas.width / 2, canvas.height / 2);
      return canvas;
    });
    stageForeground = { key, images };
    return images;
  }
  function defaults(effect) {
    const preset = presets.find((p) => p.id === effect);
    if (!preset) return {};
    if (clubDefaults[effect]) return Object.assign({}, clubDefaults[effect]);
    if (effect.startsWith("fx")) { const fxFont = { fxInkBurst: "KaiTi", fxTornadoColumn: "KaiTi" }[effect] || preset.font; return { font: fxFont, base: fxBase[effect] || "#ffffff", fill: fxFill[effect] }; }
    if (effect.startsWith("stage")) return { font: preset.font, base: "#ffffff", fill: { stageChrome: "#c5e4ff", stagePrism: "#b8a1ff", stageOrbit: "#c4b0ff", stageLaser: "#76ffe2", stagePoster: "#ff7655", stageShards: "#7cd9ef", stageWings: "#f4a4f0", stageRadar: "#8cf5b8", stageWave: "#86c9ff" }[effect] || "#ffe24a" };
    return { font: preset.font, base: "#ffffff", fill: { inkEcho: "#da4058", moonWrite: "#ddd8ff", redAccent: "#ff4659", blueLabel: "#76caff", pinkStory: "#f78abb", neonTilt: "#55ffd4", twinVertical: "#efddba", greenMatrix: "#65ff57", chromeDepth: "#9bdfff", goldFrame: "#e9c77f", prismStack: "#bda0ff", laserBracket: "#63ffd2", posterImpact: "#ff7655", orbitRing: "#b5bbff", splitWings: "#47d9f5", outlineEcho: "#ffd95b" }[effect] };
  }
  function phrase(lines, style, time, displayWindows) {
    const key = JSON.stringify([style.size, style.font, style.minTailHold, style.previewLead, style.tailHold, style.exitEffect, style.fadeOut, style.mediaEnd]);
    let cached = timing.get(lines);
    if (!cached || cached.key !== key) {
      cached = { key, windows: styleCore.windows(lines, style) };
      timing.set(lines, cached);
    }
    const visible = (displayWindows || cached.windows).filter((w) => time >= w.start && time < w.end);
    return visible.filter((w) => time >= w.line.start).at(-1) || visible[0];
  }
  function progress(line, time, mode) {
    var _a;
    if (mode === "uniform" || !((_a = line.words) == null ? void 0 : _a.length)) return styleCore.progress(line, time);
    const total = [...line.text].length;
    return line.words.reduce((sum, word) => sum + [...word.text].length * styleCore.progress(word, time), 0) / Math.max(1, total);
  }
  function glyphProgress(line, time, mode, index) {
    var _a;
    if (mode === "uniform" || !((_a = line.words) == null ? void 0 : _a.length)) return Math.max(0, Math.min(1, styleCore.progress(line, time) * [...line.text].length - index));
    let start = 0;
    for (const word of line.words || []) {
      const count = [...word.text].length;
      if (index >= start && index < start + count) return Math.max(0, Math.min(1, styleCore.progress(word, time) * count - (index - start)));
      start += count;
    }
    return 0;
  }
  function sweepSpans(ctx, line, time, mode, row, rowStart = 0) {
    var _a;
    if (mode === "uniform" || !((_a = line.words) == null ? void 0 : _a.length)) {
      const p = styleCore.progress(line, time), fullWidth = ctx.measureText(row).width;
      return [{ from: 0, width: fullWidth * p, sweepFrom: 0, sweepTo: fullWidth, inkTo: fullWidth, p }];
    }
    const glyphs = [...line.text], rowEnd = rowStart + [...row].length, spans = [];
    let index = 0;
    for (const word of line.words) {
      const end = index + [...word.text].length, left = Math.max(index, rowStart), right = Math.min(end, rowEnd);
      const p = styleCore.progress(word, time);
      if (left < right && p > 0) {
        const prefix = glyphs.slice(rowStart, left).join("");
        const before = ctx.measureText(glyphs.slice(index, left).join("")).width;
        const width = ctx.measureText(glyphs.slice(left, right).join("")).width;
        const filled = Math.max(0, Math.min(width, ctx.measureText(word.text).width * p - before));
        const from = ctx.measureText(prefix).width;
        if (filled > 0) spans.push({ from, width: filled, sweepFrom: from - before, sweepTo: from - before + ctx.measureText(word.text).width, inkTo: from + width, p });
      }
      index = end;
    }
    return spans;
  }
  function paintSpan(ctx, span, x, low, high, fill, base, draw) {
    styleCore.paintSweep(ctx, { from: x + span.sweepFrom, to: x + span.sweepTo, p: span.p, inkFrom: x + span.from, inkTo: x + span.inkTo, low, high, fill, base }, draw);
  }
  function paintPrimary(canvas, lines, input, time, settings, displayWindows) {
    var _a, _b;
    let effectId = settings.effect;
    let preset = presets.find((p) => p.id === effectId);
    if (!preset) {
      effectId = "fxMercury";
      preset = presets.find((p) => p.id === effectId);
    }
    const style = styleCore.apply({ ...input, ...defaults(effectId) }, { ...settings, effect: effectId }), ctx = canvas.getContext("2d");
    const win = phrase(lines, style, time, displayWindows);
    ctx.clearRect(0, 0, 1920, 1080);
    canvas.setAttribute("aria-label", (win == null ? void 0 : win.line.text) || "当前没有歌词");
    if (!win) return [];
    if (preset.id.startsWith("stage") || preset.id.startsWith("fx")) return paintStage(ctx, win, style, time, settings, preset);
    const line = win.line, age = Math.max(0, time - line.start), a = settings.intensity;
    const entrance = Math.min(1, age / 0.45), dx = style.offsetX, dy = style.offsetY;
    const size = style.size * 1.55, font = ((_a = settings.style) == null ? void 0 : _a.font) || preset.font;
    if (typeof document !== "undefined" && !fontRequests.has(font)) {
      fontRequests.add(font);
      (_b = document.fonts) == null ? void 0 : _b.load(`700 95px "${font}"`).catch(() => {
      });
    }
    let x = 960 + dx, y = 715 + dy;
    ctx.save();
    ctx.font = `700 ${size}px "${font}"`;
    const fitted = Math.min(size, size * 1560 / Math.max(1, ctx.measureText(line.text).width));
    ctx.font = `700 ${fitted}px "${font}"`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const width = ctx.measureText(line.text).width;
    const base = style.base, fill = style.fill;
    const id = preset.id;
    const h = fitted, w = Math.min(1560, Math.max(width, h * 3));
    y = styleCore.positionY(style, h / 2, Math.max(h * 1.6, Math.min(1080 - h * 1.6, y)));
    let sweepFill = fill;
    if (style.gradient) {
      sweepFill = ctx.createLinearGradient(x - width / 2, y + fitted, x + width / 2, y - fitted);
      style.gradientColors.forEach((color, i) => sweepFill.addColorStop(i / 2, color));
    }
    ctx.lineJoin = "round";
    ctx.lineWidth = style.outlineWidth * 2;
    ctx.strokeStyle = style.outline;
    if (style.shadow) {
      ctx.shadowColor = "#00000099";
      ctx.shadowBlur = 5;
    }
    karaoke.applyMotion(ctx, karaoke.animationFrame(win, style, time), x, y);
    const text = (color, tx = x, ty = y) => {
      ctx.fillStyle = color;
      if (style.outlineWidth) ctx.strokeText(line.text, tx, ty);
      ctx.fillText(line.text, tx, ty);
    };
    const path = (points, color, lineWidth = 2, close = false, solid = false) => {
      ctx.save();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      points.forEach(([px, py], index) => index ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
      if (close) ctx.closePath();
      if (solid) ctx.fill();
      else ctx.stroke();
      ctx.restore();
    };
    if (id === "chromeDepth" || id === "prismStack") {
      ctx.save();
      ctx.shadowBlur = 0;
      for (let i = 6; i >= 1; i--) {
        ctx.globalAlpha *= 0.88;
        text(id === "chromeDepth" ? "#324555" : ["#63225c", "#155470", "#493986"][i % 3], x + i * (2 + 2 * a), y + i * 2);
      }
      ctx.restore();
    }
    if (id === "chromeDepth") {
      const sheen = ctx.createLinearGradient(x, y - h * 0.5, x + 30 * Math.sin(age) * a, y + h * 0.5);
      for (const [stop, color] of [[0, base], [0.36, "#8294a4"], [0.48, base], [0.55, "#344456"], [0.83, fill], [1, base]]) sheen.addColorStop(stop, color);
      sweepFill = sheen;
    }
    if (id === "goldFrame" || id === "blueLabel") {
      const left = x - w / 2 - 40, right = x + w / 2 + 40, top = y - h * 0.8, bottom = y + h * 0.8;
      path([[left + 18, top], [right, top], [right, bottom - 18], [right - 18, bottom], [left, bottom], [left, top + 18], [left + 18, top]], fill, 2);
      const p = age % 4 / 4, cx = left + (right - left) * p;
      path([[cx - 18, top], [cx + 18, top]], base, 5);
    }
    if (id === "laserBracket") {
      const dx2 = w / 2 + 45, dy2 = h * 0.78, span = 24;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) path([[x + sx * (dx2 - span), y + sy * dy2], [x + sx * dx2, y + sy * dy2], [x + sx * dx2, y + sy * (dy2 - span)]], fill, 4);
      const scan = x + Math.sin(age * 0.8) * w * 0.5 * a;
      path([[scan, y + dy2 + 15], [scan + 9, y + dy2 + 23], [scan - 9, y + dy2 + 23]], fill, 1, true, true);
    }
    if (id === "posterImpact") {
      const rest = (1 - entrance) ** 3 * a;
      ctx.translate(x, y);
      ctx.scale(1 + rest * 0.12, 1 + rest * 0.12);
      ctx.rotate(-0.018);
      ctx.translate(-x, -y);
      ctx.save();
      ctx.globalAlpha *= 0.32;
      path([[x - w / 2 - 42, y - h * 0.7], [x + w / 2 + 62, y - h * 0.6], [x + w / 2 + 35, y + h * 0.74], [x - w / 2 - 65, y + h * 0.62]], fill, 1, true, true);
      ctx.restore();
      path([[x - w / 2 - 45, y + h * 0.88], [x + w / 2 - 80, y + h * 0.88]], fill, 7);
    }
    if (id === "orbitRing") {
      ctx.save();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 2;
      ctx.globalAlpha *= 0.55;
      for (const tilt of [-0.1, 0.1]) {
        ctx.beginPath();
        ctx.ellipse(x, y, w * 0.57 + 25, h * 1.1, tilt, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha *= 1.5;
      ctx.fillStyle = base;
      ctx.beginPath();
      ctx.arc(x + (w * 0.57 + 25) * Math.cos(age * 0.65 * a), y + h * 1.1 * Math.sin(age * 0.65 * a), 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    if (id === "splitWings") {
      const wing = 45 + entrance * 25 * a;
      for (const sign of [-1, 1]) for (let i = 0; i < 3; i++) {
        const edge = x + sign * (w / 2 + 20 + i * 17);
        path([[edge, y - h * 0.6], [edge + sign * wing, y], [edge, y + h * 0.6]], fill, Math.max(1, 4 - i));
      }
      path([[x - w * 0.3, y + h * 0.82], [x + w * 0.3, y + h * 0.82]], base, 2);
    }
    if (id === "outlineEcho") {
      ctx.save();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha *= 0.38;
      for (const sign of [-1, 1]) ctx.strokeText(line.text, x + sign * Math.sin(age * 0.65) * 9 * a, y + sign * h * 1.06);
      ctx.restore();
    }
    if (preset.id === "inkEcho") {
      ctx.save();
      ctx.globalAlpha *= 0.45;
      text("#982939", x - 20 - 16 * a, y + 14);
      text("#982939", x + 18, y - 12);
      ctx.restore();
      x += (1 - entrance) * 35 * a;
    }
    if (preset.id === "moonWrite") {
      y += Math.sin(age * 1.3) * 10 * a;
      ctx.shadowColor = "#bfc9ff";
      ctx.shadowBlur = 12 * a;
    }
    if (preset.id === "neonTilt") {
      ctx.translate(x, y);
      ctx.rotate(-0.045 * a);
      ctx.translate(-x, -y);
      ctx.shadowColor = fill;
      ctx.shadowBlur = 20 * a;
    }
    if (preset.id === "greenMatrix") {
      y = Math.max(fitted * 1.7, Math.min(1080 - fitted * 1.7, y));
      ctx.save();
      ctx.globalAlpha *= 0.24;
      text(fill, x, y - fitted * 1.1);
      text(fill, x, y + fitted * 1.1);
      ctx.restore();
    }
    if (preset.id === "twinVertical" && new RegExp("\\p{Script=Han}", "u").test(line.text)) {
      const glyphs = [...line.text], split = Math.ceil(glyphs.length / 2), step = Math.min(fitted, 290 / Math.max(1, split));
      y = Math.max(135 + step / 2, y);
      ctx.font = `700 ${step}px "${font}"`;
      glyphs.forEach((glyph, index) => {
        const column = index < split ? 0 : 1, row = index % split;
        const tx = x + (column ? -1 : 1) * step * 0.7, ty = y - 130 + row * step + column * 20;
        ctx.fillStyle = base;
        if (style.outlineWidth) ctx.strokeText(glyph, tx, ty);
        ctx.fillText(glyph, tx, ty);
        const gp = glyphProgress(line, time, style.sweepMode, index);
        if (style.sweep && gp > 0) {
          ctx.save();
          ctx.shadowColor = "transparent";
          styleCore.paintSweep(ctx, { from: ty - step / 2, to: ty + step / 2, p: gp, low: tx - step, high: tx + step, fill: sweepFill, base, vertical: true }, () => ctx.fillText(glyph, tx, ty));
          ctx.restore();
        }
      });
    } else {
      text(base);
      if (style.sweep) for (const span of sweepSpans(ctx, line, time, style.sweepMode, line.text)) {
        ctx.save();
        ctx.shadowColor = "transparent";
        paintSpan(ctx, span, x - width / 2, y - fitted, y + fitted, sweepFill, base, () => ctx.fillText(line.text, x, y));
        ctx.restore();
      }
      if (preset.id === "pinkStory" && line.text.length) {
        const first = [...line.text][0];
        ctx.textAlign = "left";
        ctx.fillStyle = fill;
        ctx.fillText(first, x - width / 2, y);
        ctx.textAlign = "center";
      }
    }
    if (preset.id === "blueLabel" || preset.id === "pinkStory") {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - Math.min(500, width / 2), y + fitted * 0.8);
      ctx.lineTo(x + Math.min(500, width / 2), y + fitted * 0.8);
      ctx.stroke();
    }
    ctx.restore();
    return [{ x: x - width / 2, y: y - fitted / 2, width, height: fitted, text: line.text }];
  }
  function roundRectPath(ctx, rx, ry, rw, rh, rad) {
    var r = Math.max(0, Math.min(rad, rw / 2, rh / 2));
    ctx.beginPath();
    ctx.moveTo(rx + r, ry);
    ctx.lineTo(rx + rw - r, ry);
    ctx.arcTo(rx + rw, ry, rx + rw, ry + r, r);
    ctx.lineTo(rx + rw, ry + rh - r);
    ctx.arcTo(rx + rw, ry + rh, rx + rw - r, ry + rh, r);
    ctx.lineTo(rx + r, ry + rh);
    ctx.arcTo(rx, ry + rh, rx, ry + rh - r, r);
    ctx.lineTo(rx, ry + r);
    ctx.arcTo(rx, ry, rx + r, ry, r);
    ctx.closePath();
  }
  function splitClubRows(line, maxRows) {
    var glyphs = Array.from(line.text || "");
    if (glyphs.length <= 10) return [line.text];
    var cached = stageRows.get(line);
    if (cached && cached.text === line.text && cached.maxRows === maxRows) return cached.rows.slice();
    var rows = [];
    var left = glyphs.slice();
    var count = glyphs.length > 26 && maxRows >= 3 ? 3 : 2;
    for (var i = count; i > 1; i--) {
      var cut = Math.ceil(left.length / i);
      if (wordSegments) {
        var length = 0;
        var parts = Array.from(wordSegments.segment(left.join("")));
        var ends = [];
        for (var p = 0; p < parts.length; p++) {
          length += Array.from(parts[p].segment).length;
          if (length > 0 && length < left.length) ends.push(length);
        }
        if (ends.length) {
          ends.sort(function(a2, b2) { return Math.abs(a2 - cut) - Math.abs(b2 - cut); });
          cut = ends[0];
        }
      } else if (!/[\u4e00-\u9fff]/.test(line.text)) {
        var spaces = [];
        for (var s = 0; s < left.length; s++) if (left[s] === " ") spaces.push(s + 1);
        if (spaces.length) {
          spaces.sort(function(a2, b2) { return Math.abs(a2 - cut) - Math.abs(b2 - cut); });
          cut = spaces[0];
        }
      }
      var latin = /[A-Za-z0-9'\u2019-]/;
      while (cut < left.length && latin.test(left[cut - 1]) && latin.test(left[cut])) cut++;
      if (cut >= left.length) break;
      rows.push(left.splice(0, cut).join(""));
    }
    rows.push(left.join(""));
    stageRows.set(line, { text: line.text, maxRows: maxRows, rows: rows.slice() });
    return rows;
  }
  function buildClubRowSegments(ctx, rowText, rowStart, line, time, sweepMode, rowCenterX) {
    var rowGlyphs = Array.from(rowText);
    var fullW = ctx.measureText(rowText).width;
    var startX = rowCenterX - fullW / 2;
    var units = [];
    var rowEnd = rowStart + rowGlyphs.length;
    var activeUnit = null;
    var sweepX = startX;
    var hasWords = sweepMode !== "uniform" && line.words && line.words.length > 0;
    if (hasWords) {
      var lineGlyphs = Array.from(line.text);
      var idx = 0;
      for (var wi = 0; wi < line.words.length; wi++) {
        var word = line.words[wi];
        var wLen = Array.from(word.text).length;
        var end = idx + wLen;
        var left = Math.max(idx, rowStart);
        var right = Math.min(end, rowEnd);
        if (left < right) {
          var subText = lineGlyphs.slice(left, right).join("");
          var prefixText = lineGlyphs.slice(rowStart, left).join("");
          var ux = startX + ctx.measureText(prefixText).width;
          var uw = ctx.measureText(subText).width;
          var wp = styleCore.progress(word, time);
          var wAge = time >= word.start ? time - word.start : -1;
          var wDur = Math.max(0.18, Math.min(0.32, (word.end - word.start) * 0.9));
          var pop = wAge >= 0 && wAge < wDur ? Math.sin((wAge / wDur) * Math.PI) * (1 - wAge / wDur * 0.5) : 0;
          var isAct = wp > 0 && wp < 1;
          var unit = { text: subText, x: ux, width: uw, p: wp, pop: pop, active: isAct, start: word.start, end: word.end };
          units.push(unit);
          if (wp > 0) sweepX = Math.max(sweepX, ux + uw * wp);
          if (isAct || (wp >= 1 && time <= word.end + 0.08)) activeUnit = unit;
        }
        idx = end;
      }
    } else {
      var lineP = styleCore.progress(line, time);
      var lineTotal = Math.max(1, Array.from(line.text).length);
      var lineDur = Math.max(0.3, line.end - line.start);
      var stepLen = /[\u4e00-\u9fff]/.test(rowText) ? 1 : 2;
      var pos = 0;
      while (pos < rowGlyphs.length) {
        var nextPos = Math.min(rowGlyphs.length, pos + stepLen);
        if (stepLen > 1 && /[A-Za-z0-9]/.test(rowGlyphs[pos])) {
          while (nextPos < rowGlyphs.length && /[A-Za-z0-9'\u2019-]/.test(rowGlyphs[nextPos])) nextPos++;
        }
        var chunk = rowGlyphs.slice(pos, nextPos).join("");
        var prefix = rowGlyphs.slice(0, pos).join("");
        var cx = startX + ctx.measureText(prefix).width;
        var cw = ctx.measureText(chunk).width;
        var gStart = (rowStart + pos) / lineTotal;
        var gEnd = (rowStart + nextPos) / lineTotal;
        var gp = Math.max(0, Math.min(1, (lineP - gStart) / Math.max(0.01, gEnd - gStart)));
        var vDur = Math.max(0.14, lineDur * (gEnd - gStart));
        var vElapsed = (lineP - gStart) * lineDur;
        var vPop = vElapsed >= 0 && vElapsed < Math.min(0.28, vDur + 0.12)
          ? Math.sin((vElapsed / Math.min(0.28, vDur + 0.12)) * Math.PI)
          : 0;
        var u = { text: chunk, x: cx, width: cw, p: gp, pop: vPop, active: gp > 0 && gp < 1 };
        units.push(u);
        if (gp > 0) sweepX = Math.max(sweepX, cx + cw * gp);
        if (u.active) activeUnit = u;
        pos = nextPos;
      }
      if (!activeUnit && units.length && lineP >= 1) activeUnit = units[units.length - 1];
      if (!activeUnit && units.length && lineP <= 0 && time >= line.start - 0.05) activeUnit = units[0];
    }
    return { units: units, startX: startX, fullW: fullW, sweepX: sweepX, activeUnit: activeUnit };
  }
  function findClubPrevLine(lines, line) {
    var idx = lines.indexOf(line);
    if (idx > 0 && lines[idx - 1] && lines[idx - 1].text) return lines[idx - 1];
    return null;
  }
  function drawFourPointStar(ctx, x, y, r, alpha, color) {
    if (alpha <= 0.01 || r <= 0.5) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.quadraticCurveTo(0, 0, 0, r);
    ctx.quadraticCurveTo(0, 0, -r, 0);
    ctx.quadraticCurveTo(0, 0, 0, -r);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  function shouldDrawFullscreenBackdrop(canvas) {
    if (typeof document === "undefined" || !canvas) return true;
    if (canvas.id !== "lyrics") return true;
    var layer = document.getElementById("backgroundLayer");
    if (!layer) return true;
    var nativeActive =
      (document.documentElement && document.documentElement.getAttribute("data-native-video-active") === "true") ||
      (document.body && document.body.getAttribute("data-native-video-active") === "true");
    if (nativeActive) {
      var blackout = !!(document.body && document.body.getAttribute("data-blackout") === "true");
      var frame = document.getElementById("sceneFrame");
      var blessingExclusive = !!(frame && frame.classList && frame.classList.contains("fanyu-blessing-exclusive207"));
      if (!blackout && !blessingExclusive) return false;
    }
    var nodes = layer.querySelectorAll("video, img");
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.hidden) continue;
      if (el.style && (el.style.display === "none" || el.style.visibility === "hidden" || el.style.opacity === "0")) continue;
      if (el.currentSrc || el.getAttribute("src")) return false;
    }
    return true;
  }
  function getClubContextLine(lines, idx, offset) {
    if (!lines || idx < 0) return null;
    var target = idx + offset;
    if (target >= 0 && target < lines.length && lines[target] && lines[target].text) return lines[target];
    return null;
  }
  function drawSoftGlowOrb(ctx, x, y, r, colorInner, colorMid, alpha) {
    if (alpha <= 0.005 || r <= 1) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    var g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, colorInner);
    g.addColorStop(0.45, colorMid);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  function drawVignette(ctx, strength) {
    ctx.save();
    var vg = ctx.createRadialGradient(960, 540, 260, 960, 540, 1140);
    vg.addColorStop(0, "rgba(0,0,0,0)");
    vg.addColorStop(0.7, "rgba(0,0,0," + (strength * 0.35).toFixed(3) + ")");
    vg.addColorStop(1, "rgba(0,0,0," + strength.toFixed(3) + ")");
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, 1920, 1080);
    ctx.restore();
  }
  function paintFullscreenJianying(ctx, opts) {
    var effectId = opts.effectId, canvas = opts.canvas, lines = opts.lines || [], line = opts.line;
    var lineIdx = typeof opts.lineIdx === "number" ? opts.lineIdx : lines.indexOf(line);
    var prev2 = getClubContextLine(lines, lineIdx, -2);
    var prev1 = getClubContextLine(lines, lineIdx, -1) || opts.prevLine;
    var next1 = getClubContextLine(lines, lineIdx, 1) || opts.nextLine;
    var next2 = getClubContextLine(lines, lineIdx, 2);
    var time = opts.time, age = opts.age, lineP = opts.lineP, k = opts.k, attack = opts.attack, beatWave = opts.beatWave;
    var style = opts.style, fontSpec = opts.fontSpec, baseColor = opts.baseColor, fillColor = opts.fillColor;
    var outlineW = opts.outlineW, makeSweepFill = opts.makeSweepFill;
    var fullBg = shouldDrawFullscreenBackdrop(canvas);
    var boxes = [];
    var easeIn = 1 - Math.pow(1 - Math.min(1, age / 0.42), 3);
    var easePop = 1 - Math.pow(1 - Math.min(1, age / 0.30), 4);
    var ox = style.offsetX || 0;
    var oy = (style.offsetY || 0) * 0.25;

    function fitSingle(text, maxPx, maxW, italic) {
      var sz = maxPx;
      ctx.font = (italic ? "italic " : "") + fontSpec(sz);
      var w = ctx.measureText(text).width;
      if (w > maxW && w > 0) {
        sz = Math.max(26, sz * maxW / w);
        ctx.font = (italic ? "italic " : "") + fontSpec(sz);
        w = ctx.measureText(text).width;
      }
      return { size: sz, width: w };
    }
    function drawSweptText(text, xLeft, yMid, sz, width, pVal, colBase, colFill, glowCol, glowPx, strokeCol, strokeW, italic) {
      ctx.save();
      ctx.font = (italic ? "italic " : "") + fontSpec(sz);
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      if (strokeW > 0) {
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = strokeCol || "rgba(5,8,16,0.85)";
        ctx.strokeText(text, xLeft, yMid);
      }
      ctx.fillStyle = colBase;
      ctx.fillText(text, xLeft, yMid);
      var clampedP = Math.max(0, Math.min(1, pVal));
      if (clampedP > 0.002) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(xLeft - 18, yMid - sz * 0.95, (width + 36) * clampedP, sz * 1.9);
        ctx.clip();
        if (glowCol && glowPx > 0) {
          ctx.shadowColor = glowCol;
          ctx.shadowBlur = glowPx;
        }
        ctx.fillStyle = colFill;
        ctx.fillText(text, xLeft, yMid);
        ctx.restore();
      }
      ctx.restore();
      boxes.push({ x: xLeft, y: yMid - sz / 2, width: width, height: sz, text: text });
    }
    function splitTwoHalves(text) {
      var rows = splitClubRows({ text: text }, 2);
      if (rows.length >= 2) return [rows[0], rows[1]];
      var str = String(text || "").trim();
      var chars = Array.from(str);
      if (chars.length < 4) return [str, ""];
      var target = chars.length * 0.5;
      // Prefer word boundaries (line.words or Intl.Segmenter) so Chinese words aren't split mid-word
      if (line && Array.isArray(line.words) && line.words.length >= 2 && line.text === str) {
        var bestIdx = 1, bestDiff = 9999, acc = 0;
        for (var wi = 0; wi < line.words.length - 1; wi++) {
          acc += Array.from(String(line.words[wi].text || "")).length;
          var diff = Math.abs(acc - target);
          if (diff < bestDiff) { bestDiff = diff; bestIdx = wi + 1; }
        }
        var p1 = line.words.slice(0, bestIdx).map(function(w) { return w.text || ""; }).join("").trim();
        var p2 = line.words.slice(bestIdx).map(function(w) { return w.text || ""; }).join("").trim();
        if (p1 && p2) return [p1, p2];
      }
      if (wordSegments) {
        var segs = [];
        var iter = wordSegments.segment(str);
        for (var seg of iter) segs.push(seg.segment);
        if (segs.length >= 2) {
          var sBest = 1, sDiff = 9999, sAcc = 0;
          for (var si = 0; si < segs.length - 1; si++) {
            sAcc += Array.from(segs[si]).length;
            var d = Math.abs(sAcc - target);
            if (d < sDiff) { sDiff = d; sBest = si + 1; }
          }
          var s1 = segs.slice(0, sBest).join("").trim();
          var s2 = segs.slice(sBest).join("").trim();
          if (s1 && s2) return [s1, s2];
        }
      }
      var cut = Math.ceil(chars.length * 0.5);
      return [chars.slice(0, cut).join(""), chars.slice(cut).join("")];
    }

    // =========================================================================
    // 1. 满屏流动词墙 (club_fs_aurora_wall) — 流动流体极光 + 5行全屏瀑布流歌词
    // =========================================================================
    if (effectId === "club_fs_aurora_wall") {
      if (fullBg) {
        var bgG = ctx.createLinearGradient(0, 0, 1920, 1080);
        bgG.addColorStop(0, "#050916");
        bgG.addColorStop(0.5, "#0d102b");
        bgG.addColorStop(1, "#070c1c");
        ctx.fillStyle = bgG;
        ctx.fillRect(0, 0, 1920, 1080);

        // Flowing aurora orbs
        drawSoftGlowOrb(ctx, 420 + Math.sin(time * 0.42) * 260, 290 + Math.cos(time * 0.31) * 180, 760, "rgba(124,58,237,0.52)", "rgba(79,70,229,0.22)", 0.95);
        drawSoftGlowOrb(ctx, 1480 + Math.cos(time * 0.37) * 240, 760 + Math.sin(time * 0.29) * 190, 820, "rgba(6,182,212,0.44)", "rgba(14,165,233,0.18)", 0.9);
        drawSoftGlowOrb(ctx, 1280 + Math.sin(time * 0.28 + 1.4) * 320, 240 + Math.cos(time * 0.35) * 160, 640, "rgba(236,72,153,0.34)", "rgba(168,85,247,0.14)", 0.85);

        // Subtle flowing light ribbon
        ctx.save();
        ctx.globalAlpha = 0.16;
        ctx.beginPath();
        for (var rx = 0; rx <= 1920; rx += 40) {
          var ry = 540 + Math.sin(rx * 0.0028 + time * 0.9) * 150 + Math.cos(rx * 0.0016 - time * 0.6) * 85;
          if (rx === 0) ctx.moveTo(rx, ry);
          else ctx.lineTo(rx, ry);
        }
        ctx.strokeStyle = fillColor;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.restore();

        // Ambient floating stardust
        for (var sp = 0; sp < 28; sp++) {
          var sx = (hash(sp * 11.7) * 1920 + time * (12 + (sp % 5) * 6)) % 1920;
          var sy = (hash(sp * 23.3) * 1080 - time * (8 + (sp % 4) * 4) + 1080) % 1080;
          var sa = 0.15 + 0.45 * (0.5 + 0.5 * Math.sin(time * 2.2 + sp * 1.9));
          ctx.fillStyle = sp % 3 === 0 ? fillColor : "#e0f2fe";
          ctx.globalAlpha = sa;
          ctx.beginPath();
          ctx.arc(sx, sy, 1.5 + (sp % 3) * 1.4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        drawVignette(ctx, 0.58);
      }

      // Giant translucent background watermark moving across the right side
      ctx.save();
      var wmText = line.text || "";
      var wmDrift = (1 - easeIn) * 90 - time * 18 % 220;
      ctx.font = "italic 900 250px \"PingFang SC\", \"Heiti SC\", sans-serif";
      ctx.fillStyle = fullBg ? "rgba(255,255,255,0.045)" : "rgba(255,255,255,0.08)";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(wmText, 1980 + wmDrift * 0.35, 520 + oy);
      ctx.restore();

      // Left vertical luminous timeline rail
      var railX = 114 + ox * 0.4;
      ctx.save();
      var railG = ctx.createLinearGradient(railX, 130, railX, 950);
      railG.addColorStop(0, "rgba(255,255,255,0)");
      railG.addColorStop(0.5, "rgba(255,255,255,0.32)");
      railG.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = railG;
      ctx.fillRect(railX, 130, 3, 820);

      // Active glow capsule on rail
      var capY = 535 + oy;
      ctx.shadowColor = fillColor;
      ctx.shadowBlur = 22;
      ctx.fillStyle = fillColor;
      roundRectPath(ctx, railX - 3, capY - 58, 9, 116, 5);
      ctx.fill();
      ctx.restore();

      // 5-line full-height waterfall lyrics with smooth slide transition
      var slideOffset = (1 - easeIn) * 135 * k;
      var textLeft = 176 + ox * 0.6;
      var maxTextW = 1620;
      var rowsSpec = [
        { item: prev2, y: 185 + oy + slideOffset * 0.65, size: 52, alpha: 0.22, col: "#94a3b8" },
        { item: prev1, y: 335 + oy + slideOffset * 0.85, size: 64, alpha: 0.44, col: "#cbd5e1" },
        { item: line,  y: 535 + oy + slideOffset,        size: Math.max(96, Math.min(124, style.size * 1.24)), alpha: 1.0, active: true },
        { item: next1, y: 735 + oy + slideOffset * 0.85, size: 68, alpha: 0.56, col: "#dbeafe" },
        { item: next2, y: 885 + oy + slideOffset * 0.65, size: 54, alpha: 0.28, col: "#94a3b8" }
      ];

      for (var ri = 0; ri < rowsSpec.length; ri++) {
        var r = rowsSpec[ri];
        if (!r.item || !r.item.text) continue;
        if (r.active) {
          var scaleBump = 1 + 0.055 * (1 - easeIn) * k + 0.015 * beatWave * k;
          var fm = fitSingle(r.item.text, r.size, maxTextW, false);
          ctx.save();
          ctx.translate(textLeft, r.y);
          ctx.scale(scaleBump, scaleBump);
          // Backlight aura behind current singing line
          drawSoftGlowOrb(ctx, Math.min(fm.width * Math.max(0.2, lineP), maxTextW * 0.7), 0, 240, "rgba(103,245,255,0.22)", "rgba(167,139,250,0.08)", 0.9);
          var sweepG = makeSweepFill(0, -fm.size * 0.5, fm.width, fm.size * 0.5, [
            [0, "#ffffff"],
            [0.45, fillColor],
            [1, "#c4b5fd"]
          ]);
          drawSweptText(
            r.item.text, 0, 0, fm.size, fm.width, lineP,
            "rgba(226,238,255,0.52)", sweepG, fillColor, 26 * k,
            fullBg ? "rgba(6,10,24,0.45)" : "rgba(4,8,18,0.88)",
            fullBg ? 4 : Math.max(6, outlineW), false
          );
          // Subtle progress bar directly under active line
          var barW = Math.min(fm.width, 820);
          ctx.fillStyle = "rgba(255,255,255,0.14)";
          roundRectPath(ctx, 0, fm.size * 0.66, barW, 4, 2);
          ctx.fill();
          var pg = ctx.createLinearGradient(0, 0, barW, 0);
          pg.addColorStop(0, fillColor);
          pg.addColorStop(1, "#c084fc");
          ctx.fillStyle = pg;
          roundRectPath(ctx, 0, fm.size * 0.66, Math.max(12, barW * lineP), 4, 2);
          ctx.fill();
          ctx.restore();
        } else {
          var sm = fitSingle(r.item.text, r.size, maxTextW - 80, false);
          ctx.save();
          ctx.globalAlpha = fullBg ? r.alpha : Math.min(0.88, r.alpha + 0.18);
          ctx.font = fontSpec(sm.size);
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          if (!fullBg) {
            ctx.lineWidth = Math.max(4, outlineW * 0.75);
            ctx.strokeStyle = "rgba(4,8,18,0.82)";
            ctx.strokeText(r.item.text, textLeft, r.y);
          }
          ctx.fillStyle = r.col;
          ctx.fillText(r.item.text, textLeft, r.y);
          ctx.restore();
        }
      }
      return boxes;
    }

    // =========================================================================
    // 2. 全屏黑胶唱片 (club_fs_vinyl_stage) — 左巨幕旋转黑胶频谱环 + 右全高滚动歌词
    // =========================================================================
    if (effectId === "club_fs_vinyl_stage") {
      if (fullBg) {
        var vbg = ctx.createLinearGradient(0, 0, 1920, 1080);
        vbg.addColorStop(0, "#190b10");
        vbg.addColorStop(0.45, "#0f0d16");
        vbg.addColorStop(1, "#070910");
        ctx.fillStyle = vbg;
        ctx.fillRect(0, 0, 1920, 1080);

        // Warm film bokeh orbs across the whole screen
        var bokehCols = [
          ["rgba(255,140,90,0.34)", "rgba(255,95,65,0.12)"],
          ["rgba(251,191,36,0.28)", "rgba(245,158,11,0.10)"],
          ["rgba(236,72,153,0.26)", "rgba(190,24,93,0.08)"]
        ];
        for (var bi = 0; bi < 12; bi++) {
          var bx = (hash(bi * 19.1) * 1920 + Math.sin(time * (0.25 + (bi % 4) * 0.07) + bi) * 110 + 1920) % 1920;
          var by = (hash(bi * 31.7) * 1080 + Math.cos(time * (0.22 + (bi % 3) * 0.08) + bi * 2) * 80 + 1080) % 1080;
          var br = 110 + (bi % 4) * 75;
          var bc = bokehCols[bi % bokehCols.length];
          drawSoftGlowOrb(ctx, bx, by, br, bc[0], bc[1], 0.85);
        }
        drawVignette(ctx, 0.62);
      }

      // Left stage: Huge Vinyl Record + 56-bar circular audio visualizer + Tonearm
      var vx = 475 + ox * 0.35;
      var vy = 540 + oy * 0.5;
      var discR = 302;

      // Ambient warm halo behind vinyl
      drawSoftGlowOrb(ctx, vx, vy, 450, "rgba(255,120,75,0.36)", "rgba(255,180,90,0.12)", fullBg ? 0.95 : 0.55);

      // Circular spectrum bars around the vinyl
      ctx.save();
      ctx.translate(vx, vy);
      var bars = 56;
      for (var sbi = 0; sbi < bars; sbi++) {
        var ang = (sbi / bars) * Math.PI * 2 + time * 0.18;
        var wave = 0.3 + 0.7 * Math.pow(0.5 + 0.5 * Math.sin(sbi * 0.75 + time * 5.2 + Math.cos(sbi * 0.35 - time * 3.1)), 2);
        var barLen = (14 + wave * 58 * k) * (0.85 + 0.35 * beatWave);
        var r0 = discR + 18;
        var r1 = r0 + barLen;
        ctx.strokeStyle = sbi % 2 === 0 ? fillColor : "#ffd29d";
        ctx.globalAlpha = (fullBg ? 0.68 : 0.78) * (0.45 + 0.55 * wave);
        ctx.lineWidth = 4.5;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * r0, Math.sin(ang) * r0);
        ctx.lineTo(Math.cos(ang) * r1, Math.sin(ang) * r1);
        ctx.stroke();
      }
      ctx.restore();

      // Spinning vinyl disc
      ctx.save();
      ctx.translate(vx, vy);
      ctx.rotate(time * 0.95);

      // Outer disc shadow & body
      ctx.shadowColor = "rgba(0,0,0,0.75)";
      ctx.shadowBlur = 45;
      ctx.beginPath();
      ctx.arc(0, 0, discR, 0, Math.PI * 2);
      ctx.fillStyle = "#0e1015";
      ctx.fill();
      ctx.shadowBlur = 0;

      // Rim highlight
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(255,235,210,0.28)";
      ctx.stroke();

      // Grooves
      for (var gr = 128; gr < discR - 10; gr += 11) {
        ctx.beginPath();
        ctx.arc(0, 0, gr, 0, Math.PI * 2);
        ctx.strokeStyle = gr % 22 === 0 ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.04)";
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }

      // Dual vinyl specular sheen wedges
      var sheenG = ctx.createLinearGradient(-discR, -discR, discR, discR);
      sheenG.addColorStop(0, "rgba(255,255,255,0.0)");
      sheenG.addColorStop(0.45, "rgba(255,244,230,0.16)");
      sheenG.addColorStop(0.55, "rgba(255,244,230,0.05)");
      sheenG.addColorStop(1, "rgba(255,255,255,0.0)");
      ctx.fillStyle = sheenG;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, discR - 4, -0.75, -0.18);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, discR - 4, Math.PI - 0.75, Math.PI - 0.18);
      ctx.closePath();
      ctx.fill();

      // Center album label
      var lblR = 110;
      var lblG = ctx.createRadialGradient(-24, -24, 12, 0, 0, lblR);
      lblG.addColorStop(0, "#ffe4b5");
      lblG.addColorStop(0.5, fillColor);
      lblG.addColorStop(1, "#7c1d34");
      ctx.beginPath();
      ctx.arc(0, 0, lblR, 0, Math.PI * 2);
      ctx.fillStyle = lblG;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.stroke();

      // Decorative ring on label
      ctx.beginPath();
      ctx.arc(0, 0, 74, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 22, 0, Math.PI * 2);
      ctx.fillStyle = "#0c0e14";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, 8, 0, Math.PI * 2);
      ctx.fillStyle = "#e2e8f0";
      ctx.fill();
      ctx.restore();

      // Tonearm
      ctx.save();
      var armX = vx + 266, armY = vy - 255;
      ctx.translate(armX, armY);
      // Base mount
      ctx.beginPath();
      ctx.arc(0, 0, 32, 0, Math.PI * 2);
      ctx.fillStyle = "#1f2430";
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "rgba(255,235,215,0.45)";
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 12, 0, Math.PI * 2);
      ctx.fillStyle = "#f8fafc";
      ctx.fill();
      // Rotating arm shaft
      ctx.rotate(0.36 + Math.sin(time * 1.5) * 0.018);
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 9;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-18, 220);
      ctx.lineTo(-68, 295);
      ctx.stroke();
      // Cartridge head
      ctx.fillStyle = fillColor;
      roundRectPath(ctx, -84, 286, 30, 44, 6);
      ctx.fill();
      ctx.restore();

      // Right Stage: Full-height 5-line rolling lyrics
      var rightX = 918 + ox * 0.45;
      var rightMaxW = 895;

      // Top elegant badge
      ctx.save();
      ctx.font = "600 18px \"PingFang SC\", sans-serif";
      ctx.fillStyle = "rgba(255,214,170,0.68)";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText("LIVE STAGE  ·  VINYL LYRICS", rightX, 148 + oy);
      var divG = ctx.createLinearGradient(rightX, 174 + oy, rightX + 520, 174 + oy);
      divG.addColorStop(0, fillColor);
      divG.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = divG;
      ctx.fillRect(rightX, 174 + oy, 520, 2);
      ctx.restore();

      var vSlide = (1 - easeIn) * 110 * k;
      var vRows = [
        { item: prev2, y: 265 + oy + vSlide * 0.65, size: 42, alpha: 0.24 },
        { item: prev1, y: 382 + oy + vSlide * 0.85, size: 52, alpha: 0.48 },
        { item: line,  y: 535 + oy + vSlide,        size: Math.max(78, Math.min(98, style.size * 1.04)), alpha: 1.0, active: true },
        { item: next1, y: 690 + oy + vSlide * 0.85, size: 54, alpha: 0.58 },
        { item: next2, y: 805 + oy + vSlide * 0.65, size: 42, alpha: 0.28 }
      ];

      for (var vi = 0; vi < vRows.length; vi++) {
        var vr = vRows[vi];
        if (!vr.item || !vr.item.text) continue;
        if (vr.active) {
          var vm = fitSingle(vr.item.text, vr.size, rightMaxW, false);
          var vf = makeSweepFill(rightX, vr.y - vm.size / 2, rightX + vm.width, vr.y + vm.size / 2, [
            [0, "#fff7ed"],
            [0.45, fillColor],
            [1, "#fbbf24"]
          ]);
          drawSweptText(
            vr.item.text, rightX, vr.y, vm.size, vm.width, lineP,
            "rgba(245,230,218,0.5)", vf, fillColor, 24 * k,
            fullBg ? "rgba(18,8,12,0.5)" : "rgba(8,6,12,0.9)",
            fullBg ? 4 : Math.max(6, outlineW), false
          );
        } else {
          var vsm = fitSingle(vr.item.text, vr.size, rightMaxW - 30, false);
          ctx.save();
          ctx.globalAlpha = fullBg ? vr.alpha : Math.min(0.88, vr.alpha + 0.2);
          ctx.font = fontSpec(vsm.size);
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          if (!fullBg) {
            ctx.lineWidth = Math.max(4, outlineW * 0.7);
            ctx.strokeStyle = "rgba(8,6,12,0.85)";
            ctx.strokeText(vr.item.text, rightX, vr.y);
          }
          ctx.fillStyle = "#f1e4da";
          ctx.fillText(vr.item.text, rightX, vr.y);
          ctx.restore();
        }
      }

      // Bottom full-width player progress bar
      var pbY = 916 + oy, pbW = 820;
      ctx.save();
      ctx.fillStyle = "rgba(255,255,255,0.16)";
      roundRectPath(ctx, rightX, pbY, pbW, 6, 3);
      ctx.fill();
      var pGrad = ctx.createLinearGradient(rightX, pbY, rightX + pbW, pbY);
      pGrad.addColorStop(0, fillColor);
      pGrad.addColorStop(1, "#fde68a");
      ctx.fillStyle = pGrad;
      var curW = Math.max(14, pbW * lineP);
      roundRectPath(ctx, rightX, pbY, curW, 6, 3);
      ctx.fill();
      ctx.shadowColor = "#fde68a";
      ctx.shadowBlur = 18;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(rightX + curW, pbY + 3, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return boxes;
    }

    // =========================================================================
    // 3. 运镜冲击大字 (club_fs_kinetic_cam) — 镜头推拉倾斜切换 + 巨字水印 + 爆燃大字
    // =========================================================================
    if (effectId === "club_fs_kinetic_cam") {
      var camDir = (lineIdx % 2 === 0 ? 1 : -1);
      if (fullBg) {
        var kbg = ctx.createLinearGradient(0, 0, 1920, 1080);
        kbg.addColorStop(0, "#070811");
        kbg.addColorStop(0.5, "#110d20");
        kbg.addColorStop(1, "#060910");
        ctx.fillStyle = kbg;
        ctx.fillRect(0, 0, 1920, 1080);

        // Sweeping diagonal stage beams
        ctx.save();
        ctx.globalAlpha = 0.22;
        var b1x = 960 + Math.sin(time * 0.9) * 520;
        var beam1 = ctx.createLinearGradient(b1x - 280, 0, b1x + 280, 1080);
        beam1.addColorStop(0, "rgba(217,255,59,0)");
        beam1.addColorStop(0.5, fillColor);
        beam1.addColorStop(1, "rgba(217,255,59,0)");
        ctx.fillStyle = beam1;
        ctx.beginPath();
        ctx.moveTo(b1x - 160, 0); ctx.lineTo(b1x + 120, 0);
        ctx.lineTo(b1x + 540, 1080); ctx.lineTo(b1x + 180, 1080);
        ctx.closePath();
        ctx.fill();

        var b2x = 960 - Math.cos(time * 0.75) * 480;
        var beam2 = ctx.createLinearGradient(b2x + 260, 0, b2x - 260, 1080);
        beam2.addColorStop(0, "rgba(56,189,248,0)");
        beam2.addColorStop(0.5, "#38bdf8");
        beam2.addColorStop(1, "rgba(56,189,248,0)");
        ctx.fillStyle = beam2;
        ctx.beginPath();
        ctx.moveTo(b2x + 140, 0); ctx.lineTo(b2x - 120, 0);
        ctx.lineTo(b2x - 520, 1080); ctx.lineTo(b2x - 180, 1080);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Shockwave rings triggered on every line change
        if (age < 0.95) {
          var ringP = Math.min(1, age / 0.95);
          ctx.save();
          ctx.strokeStyle = fillColor;
          ctx.globalAlpha = (1 - ringP) * 0.42 * k;
          ctx.lineWidth = 6 * (1 - ringP) + 1.5;
          ctx.beginPath();
          ctx.arc(960, 540, 140 + ringP * 760, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = "#38bdf8";
          ctx.globalAlpha = (1 - ringP) * 0.28 * k;
          ctx.beginPath();
          ctx.arc(960, 540, 60 + ringP * 540, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        drawVignette(ctx, 0.56);
      }

      // Giant kinetic outlined typography ribbons scrolling across top & bottom
      ctx.save();
      var ribbonTxt = (line.text + "   ").repeat(3);
      var drift1 = -((time * 130) % 900);
      var drift2 = ((time * 110) % 900) - 900;
      ctx.font = "italic 900 220px \"Heiti SC\", \"PingFang SC\", sans-serif";
      ctx.lineWidth = 3;
      ctx.strokeStyle = fullBg ? "rgba(255,255,255,0.08)" : "rgba(255,255,255,0.12)";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.strokeText(ribbonTxt, drift1, 185);
      ctx.strokeText(ribbonTxt, drift2, 885);
      ctx.restore();

      // Viewfinder corner brackets (gives instant CapCut camera-rig feel)
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.34)";
      ctx.lineWidth = 3;
      var pad = 56, arm = 44;
      ctx.beginPath();
      ctx.moveTo(pad, pad + arm); ctx.lineTo(pad, pad); ctx.lineTo(pad + arm, pad);
      ctx.moveTo(1920 - pad - arm, pad); ctx.lineTo(1920 - pad, pad); ctx.lineTo(1920 - pad, pad + arm);
      ctx.moveTo(pad, 1080 - pad - arm); ctx.lineTo(pad, 1080 - pad); ctx.lineTo(pad + arm, 1080 - pad);
      ctx.moveTo(1920 - pad - arm, 1080 - pad); ctx.lineTo(1920 - pad, 1080 - pad); ctx.lineTo(1920 - pad, 1080 - pad - arm);
      ctx.stroke();
      ctx.fillStyle = fillColor;
      ctx.beginPath(); ctx.arc(pad + 26, pad + 26, 7, 0, Math.PI * 2); ctx.fill();
      ctx.font = "700 20px \"PingFang SC\", sans-serif";
      ctx.fillStyle = "rgba(255,255,255,0.68)";
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText("KINETIC CAM  ·  60FPS", pad + 44, pad + 26);
      ctx.restore();

      // Camera transform: slam-zoom + alternate tilt + subtle continuous push-in
      ctx.save();
      var camAngle = camDir * (0.055 * (0.45 + 0.55 * easePop) * k);
      var camScale = 1 + 0.22 * attack * k + (lineP * 0.055 * k);
      var shakeX = attack > 0.2 ? Math.sin(age * 95) * 14 * attack * k : 0;
      var shakeY = attack > 0.2 ? Math.cos(age * 112) * 9 * attack * k : 0;
      ctx.translate(960 + ox + shakeX, 530 + oy + shakeY);
      ctx.rotate(camAngle);
      ctx.scale(camScale, camScale);

      var kParts = splitTwoHalves(line.text);
      var topText = kParts[0];
      var botText = kParts[1] || "";

      // Top giant punch line with animated neon highlight block
      var km1 = fitSingle(topText, botText ? 144 : 158, 1520, true);
      var topY = botText ? -92 : 0;
      var topX = -km1.width / 2 - (botText ? 60 : 0);
      var pTop = botText ? Math.min(1, lineP * 1.95) : lineP;

      // Skewed kinetic highlight bar behind swept portion of top line
      var barFillW = Math.max(40, (km1.width + 44) * Math.min(1, pTop + 0.12));
      ctx.save();
      ctx.transform(1, 0, -0.18, 1, 0, 0);
      ctx.fillStyle = fillColor;
      ctx.globalAlpha = 0.92;
      roundRectPath(ctx, topX - 20, topY - km1.size * 0.54, barFillW, km1.size * 1.08, 14);
      ctx.fill();
      ctx.restore();

      // RGB glitch edge flash on entry
      if (attack > 0.1) {
        ctx.save();
        ctx.font = "italic " + fontSpec(km1.size);
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.globalAlpha = attack * 0.65;
        ctx.fillStyle = "#ff2a6d";
        ctx.fillText(topText, topX - 10 * attack, topY - 4 * attack);
        ctx.fillStyle = "#05d9e8";
        ctx.fillText(topText, topX + 10 * attack, topY + 4 * attack);
        ctx.restore();
      }
      // Dark crisp ink over neon block + bright white on unswept half
      drawSweptText(
        topText, topX, topY, km1.size, km1.width, pTop,
        "#ffffff", "#0b0f19", "#ffffff", 0,
        "rgba(6,10,18,0.92)", Math.max(7, outlineW + 2), true
      );

      // Second offset punch line
      if (botText) {
        var km2 = fitSingle(botText, 124, 1480, true);
        var botY = 98;
        var botX = -km2.width / 2 + 75;
        var pBot = Math.max(0, Math.min(1, (lineP - 0.44) / 0.56));
        var botFill = makeSweepFill(botX, botY - km2.size / 2, botX + km2.width, botY + km2.size / 2, [
          [0, "#38f3ff"],
          [0.5, "#ffffff"],
          [1, fillColor]
        ]);
        // Thick offset drop shadow
        ctx.save();
        ctx.font = "italic " + fontSpec(km2.size);
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillStyle = "rgba(56,243,255,0.28)";
        ctx.fillText(botText, botX + 10, botY + 10);
        ctx.restore();

        drawSweptText(
          botText, botX, botY, km2.size, km2.width, pBot,
          "rgba(235,245,255,0.78)", botFill, "#38f3ff", 28 * k,
          "#050811", Math.max(9, outlineW + 3), true
        );
      }
      ctx.restore();

      // Bottom edge NEXT preview ticker
      if (next1 && next1.text) {
        ctx.save();
        var nm = fitSingle("NEXT  ▸  " + next1.text, 34, 1480, false);
        var pillW = nm.width + 64, pillH = 60;
        var px = 960 - pillW / 2, py = 955;
        ctx.fillStyle = fullBg ? "rgba(255,255,255,0.08)" : "rgba(6,10,20,0.68)";
        ctx.strokeStyle = "rgba(255,255,255,0.22)";
        ctx.lineWidth = 1.5;
        roundRectPath(ctx, px, py, pillW, pillH, 30);
        ctx.fill(); ctx.stroke();
        ctx.font = fontSpec(nm.size);
        ctx.fillStyle = "rgba(235,244,255,0.84)";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("NEXT  ▸  " + next1.text, 960, py + pillH / 2);
        ctx.restore();
      }
      return boxes;
    }

    // =========================================================================
    // 4. 双色水波流光 (club_fs_ripple_flow) — 丝绸双色水波底 + 错落斜排大字 + 星芒
    // =========================================================================
    if (effectId === "club_fs_ripple_flow") {
      if (fullBg) {
        var rbg = ctx.createLinearGradient(0, 0, 1920, 1080);
        rbg.addColorStop(0, "#071024");
        rbg.addColorStop(0.5, "#150c2b");
        rbg.addColorStop(1, "#081729");
        ctx.fillStyle = rbg;
        ctx.fillRect(0, 0, 1920, 1080);

        drawSoftGlowOrb(ctx, 360 + Math.cos(time * 0.4) * 180, 320 + Math.sin(time * 0.35) * 140, 720, "rgba(34,211,238,0.42)", "rgba(56,189,248,0.14)", 0.9);
        drawSoftGlowOrb(ctx, 1540 + Math.sin(time * 0.36) * 200, 740 + Math.cos(time * 0.32) * 150, 760, "rgba(232,121,249,0.40)", "rgba(192,132,252,0.14)", 0.9);

        // 5 silk dual-color sine water-ripple layers filling the canvas
        for (var wi = 0; wi < 5; wi++) {
          ctx.save();
          var baseY = 230 + wi * 155;
          var amp = 34 + (wi % 3) * 18;
          var freq = 0.0022 + wi * 0.00045;
          var speed = (wi % 2 === 0 ? 1 : -1) * (0.75 + wi * 0.16);
          ctx.beginPath();
          ctx.moveTo(0, 1080);
          for (var wx = 0; wx <= 1920; wx += 32) {
            var wy = baseY + Math.sin(wx * freq + time * speed + wi * 1.4) * amp + Math.cos(wx * freq * 1.7 - time * speed * 0.8) * (amp * 0.45);
            ctx.lineTo(wx, wy);
          }
          ctx.lineTo(1920, 1080);
          ctx.closePath();
          var wg = ctx.createLinearGradient(0, baseY - amp, 1920, baseY + 260);
          if (wi % 2 === 0) {
            wg.addColorStop(0, "rgba(34,211,238,0.15)");
            wg.addColorStop(0.5, "rgba(168,85,247,0.08)");
            wg.addColorStop(1, "rgba(10,16,38,0.02)");
          } else {
            wg.addColorStop(0, "rgba(244,114,255,0.14)");
            wg.addColorStop(0.5, "rgba(56,189,248,0.07)");
            wg.addColorStop(1, "rgba(10,16,38,0.02)");
          }
          ctx.fillStyle = wg;
          ctx.fill();

          // Luminous wave crest line
          ctx.beginPath();
          for (var lx = 0; lx <= 1920; lx += 32) {
            var ly = baseY + Math.sin(lx * freq + time * speed + wi * 1.4) * amp + Math.cos(lx * freq * 1.7 - time * speed * 0.8) * (amp * 0.45);
            if (lx === 0) ctx.moveTo(lx, ly);
            else ctx.lineTo(lx, ly);
          }
          ctx.strokeStyle = wi % 2 === 0 ? "rgba(103,232,249,0.28)" : "rgba(240,171,252,0.26)";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.restore();
        }
        drawVignette(ctx, 0.5);
      }

      // Shimmering four-point stars scattered across the stage
      for (var sti = 0; sti < 18; sti++) {
        var stx = hash(sti * 17.9 + 1.3) * 1760 + 80;
        var sty = hash(sti * 29.1 + 4.7) * 920 + 80 + Math.sin(time * 1.4 + sti) * 14;
        var sta = Math.max(0, 0.25 + 0.72 * Math.sin(time * (2.2 + (sti % 4) * 0.5) + sti * 2.1));
        drawFourPointStar(ctx, stx, sty, 7 + (sti % 4) * 5, sta * (fullBg ? 0.9 : 0.8), sti % 2 === 0 ? "#a5f3fc" : "#f5d0fe");
      }

      // Top-left previous line echo
      if (prev1 && prev1.text) {
        var rpm = fitSingle(prev1.text, 48, 1280, true);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.42 : 0.65;
        ctx.font = "italic " + fontSpec(rpm.size);
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillStyle = "#bae6fd";
        ctx.fillText(prev1.text, 150 + ox * 0.5, 195 + oy);
        var lineG = ctx.createLinearGradient(150, 232, 680, 232);
        lineG.addColorStop(0, "rgba(103,232,249,0.5)");
        lineG.addColorStop(1, "rgba(244,114,255,0)");
        ctx.fillStyle = lineG;
        ctx.fillRect(150 + ox * 0.5, 232 + oy, 530, 2);
        ctx.restore();
      }

      // Staggered diagonal editorial split for current line
      var rParts = splitTwoHalves(line.text);
      var rTop = rParts[0], rBot = rParts[1] || "";
      var enterShift = (1 - easeIn) * 70 * k;

      var rm1 = fitSingle(rTop, rBot ? 128 : 138, 1460, false);
      var rx1 = (rBot ? 155 : 960 - rm1.width / 2) + ox - enterShift;
      var ry1 = (rBot ? 445 : 535) + oy;
      var rp1 = rBot ? Math.min(1, lineP * 1.95) : lineP;

      // Soft frosted glow ribbon behind top part
      ctx.save();
      var bandG = ctx.createLinearGradient(rx1 - 40, ry1, rx1 + rm1.width + 120, ry1);
      bandG.addColorStop(0, "rgba(34,211,238,0.22)");
      bandG.addColorStop(0.6, "rgba(232,121,249,0.16)");
      bandG.addColorStop(1, "rgba(232,121,249,0)");
      ctx.fillStyle = bandG;
      roundRectPath(ctx, rx1 - 36, ry1 - rm1.size * 0.55, rm1.width + 120, rm1.size * 1.1, 26);
      ctx.fill();
      ctx.restore();

      var rf1 = makeSweepFill(rx1, ry1 - rm1.size / 2, rx1 + rm1.width, ry1 + rm1.size / 2, [
        [0, "#a5f3fc"],
        [0.5, "#ffffff"],
        [1, fillColor]
      ]);
      drawSweptText(
        rTop, rx1, ry1, rm1.size, rm1.width, rp1,
        "rgba(224,242,254,0.52)", rf1, "#67e8f9", 26 * k,
        fullBg ? "rgba(8,14,34,0.48)" : "rgba(6,10,24,0.88)",
        fullBg ? 4 : Math.max(6, outlineW), false
      );

      if (rBot) {
        var rm2 = fitSingle(rBot, 114, 1420, false);
        var rx2 = Math.max(180, 1755 - rm2.width) + ox + enterShift;
        var ry2 = 640 + oy;
        var rp2 = Math.max(0, Math.min(1, (lineP - 0.45) / 0.55));

        var rf2 = makeSweepFill(rx2, ry2 - rm2.size / 2, rx2 + rm2.width, ry2 + rm2.size / 2, [
          [0, "#f5d0fe"],
          [0.5, fillColor],
          [1, "#67e8f9"]
        ]);
        drawSweptText(
          rBot, rx2, ry2, rm2.size, rm2.width, rp2,
          "rgba(245,208,254,0.48)", rf2, fillColor, 28 * k,
          fullBg ? "rgba(18,8,34,0.48)" : "rgba(6,10,24,0.88)",
          fullBg ? 4 : Math.max(6, outlineW), false
        );
      }

      // Bottom-right next line echo
      if (next1 && next1.text) {
        var rnm = fitSingle(next1.text, 50, 1300, false);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.54 : 0.74;
        ctx.font = fontSpec(rnm.size);
        ctx.textAlign = "right"; ctx.textBaseline = "middle";
        ctx.fillStyle = "#f5d0fe";
        ctx.fillText(next1.text, 1765 + ox * 0.5, 885 + oy);
        var nLineG = ctx.createLinearGradient(1765 - 520, 845, 1765, 845);
        nLineG.addColorStop(0, "rgba(34,211,238,0)");
        nLineG.addColorStop(1, "rgba(244,114,255,0.52)");
        ctx.fillStyle = nLineG;
        ctx.fillRect(1765 - 520 + ox * 0.5, 845 + oy, 520, 2);
        ctx.restore();
      }
      return boxes;
    }

    // =========================================================================
    if (effectId === "club_fs_guochao_scroll") {
      // 5. 国潮水墨满屏 (club_fs_guochao_scroll) — 流云远山金箔 + 多列竖排书法 + 朱印
      // =========================================================================
      if (fullBg) {
        var gbg = ctx.createLinearGradient(0, 0, 1920, 1080);
        gbg.addColorStop(0, "#0c0a08");
        gbg.addColorStop(0.55, "#19130c");
        gbg.addColorStop(1, "#0b0907");
        ctx.fillStyle = gbg;
        ctx.fillRect(0, 0, 1920, 1080);
  
        // Ink-wash mist & warm lantern glow
        drawSoftGlowOrb(ctx, 1040 + Math.sin(time * 0.25) * 120, 440 + Math.cos(time * 0.2) * 80, 760, "rgba(217,155,46,0.28)", "rgba(146,84,22,0.10)", 0.95);
        drawSoftGlowOrb(ctx, 420 + Math.cos(time * 0.22) * 140, 760, 620, "rgba(180,145,95,0.18)", "rgba(80,62,40,0.06)", 0.9);
  
        // Parallax misty ink mountains along bottom
        var mtLayers = [
          { y: 840, amp: 135, freq: 0.0021, spd: 8, col: "rgba(36,28,20,0.52)" },
          { y: 905, amp: 95,  freq: 0.0032, spd: 16, col: "rgba(24,18,13,0.72)" },
          { y: 970, amp: 58,  freq: 0.0045, spd: 26, col: "rgba(14,11,8,0.88)" }
        ];
        for (var mi = 0; mi < mtLayers.length; mi++) {
          var ml = mtLayers[mi];
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(0, 1080);
          for (var mx = 0; mx <= 1920; mx += 48) {
            var my = ml.y - Math.abs(Math.sin((mx + time * ml.spd) * ml.freq + mi * 2.1)) * ml.amp - Math.sin((mx - time * ml.spd * 0.5) * ml.freq * 2.2) * (ml.amp * 0.25);
            ctx.lineTo(mx, my);
          }
          ctx.lineTo(1920, 1080);
          ctx.closePath();
          ctx.fillStyle = ml.col;
          ctx.fill();
          ctx.restore();
        }
  
        // Drifting gold leaf flecks
        for (var gi = 0; gi < 26; gi++) {
          var gx = (hash(gi * 13.7) * 1920 + Math.sin(time * 0.7 + gi) * 45 + 1920) % 1920;
          var gy = (hash(gi * 27.1) * 1080 - time * (16 + (gi % 4) * 7) + 1080) % 1080;
          var ga = 0.2 + 0.6 * (0.5 + 0.5 * Math.sin(time * 2.5 + gi * 1.7));
          ctx.save();
          ctx.translate(gx, gy);
          ctx.rotate(time * 0.8 + gi);
          ctx.globalAlpha = ga;
          ctx.fillStyle = gi % 3 === 0 ? "#fde68a" : fillColor;
          ctx.fillRect(-3, -1.5, 6 + (gi % 3) * 3, 3);
          ctx.restore();
        }
  
        // Elegant thin double scroll frame
        ctx.save();
        ctx.strokeStyle = "rgba(245,196,81,0.22)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(46, 42, 1828, 996);
        ctx.strokeStyle = "rgba(245,196,81,0.11)";
        ctx.strokeRect(58, 54, 1804, 972);
        ctx.restore();
        drawVignette(ctx, 0.55);
      }
  
      // Check if current line has CJK characters for vertical scroll calligraphy
      var hasCJK = /[\u4e00-\u9fff]/.test(line.text || "");
      if (hasCJK) {
        function drawVerticalColumn(colText, colX, topY, maxH, maxCharSz, alphaVal, isActive, pVal) {
          var chars = Array.from(colText || "");
          if (!chars.length) return null;
          var step = Math.min(maxCharSz * 1.08, maxH / Math.max(1, chars.length));
          var charSz = Math.min(maxCharSz, step * 0.92);
          var totalH = step * chars.length;
          var startY = topY + (maxH - totalH) * 0.35 + charSz * 0.5;
          ctx.save();
          ctx.globalAlpha = alphaVal;
          ctx.font = fontSpec(charSz);
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.lineJoin = "round";
          for (var ci = 0; ci < chars.length; ci++) {
            var cyPos = startY + ci * step;
            var cp = isActive ? Math.max(0, Math.min(1, pVal * chars.length - ci)) : 0;
            var cScale = isActive ? (1 + 0.08 * Math.sin(cp * Math.PI) * k) : 1;
            ctx.save();
            ctx.translate(colX, cyPos);
            ctx.scale(cScale, cScale);
            if (!fullBg || isActive) {
              ctx.lineWidth = isActive ? Math.max(5, outlineW) : 3;
              ctx.strokeStyle = "rgba(12,9,6,0.82)";
              ctx.strokeText(chars[ci], 0, 0);
            }
            if (isActive && cp > 0.05) {
              ctx.shadowColor = fillColor;
              ctx.shadowBlur = 24 * cp * k;
              var cg = makeSweepFill(0, -charSz / 2, 0, charSz / 2, [
                [0, "#fff8dc"],
                [0.5, fillColor],
                [1, "#c8861e"]
              ]);
              ctx.fillStyle = cg;
            } else {
              ctx.fillStyle = isActive ? "rgba(244,232,208,0.62)" : "#dfd2ba";
            }
            ctx.fillText(chars[ci], 0, 0);
            ctx.restore();
          }
          ctx.restore();
          if (isActive) {
            boxes.push({ x: colX - charSz / 2, y: startY - charSz / 2, width: charSz, height: totalH, text: colText });
          }
          return { bottomY: startY + totalH, charSz: charSz };
        }
  
        // Traditional right-to-left multi-column composition spanning the whole screen
        var slideX = (1 - easeIn) * 55 * k;
        if (prev1 && prev1.text) drawVerticalColumn(prev1.text, 1520 + ox * 0.4 + slideX, 130 + oy, 760, 56, fullBg ? 0.34 : 0.52, false, 0);
  
        // Main active calligraphy column + vertical golden ink line + vermilion seal
        var mainX = 1105 + ox * 0.6 + slideX * 0.6;
        ctx.save();
        var gLine = ctx.createLinearGradient(mainX + 78, 100, mainX + 78, 960);
        gLine.addColorStop(0, "rgba(245,196,81,0)");
        gLine.addColorStop(0.5, "rgba(245,196,81,0.58)");
        gLine.addColorStop(1, "rgba(245,196,81,0)");
        ctx.fillStyle = gLine;
        ctx.fillRect(mainX + 78, 100, 2.5, 860);
        ctx.restore();
  
        var mainInfo = drawVerticalColumn(line.text, mainX, 115 + oy, 820, 106, 1.0, true, lineP);
  
        // Vermilion traditional square stamp beside main column
        if (mainInfo) {
          var sealX = mainX - 96;
          var sealY = Math.min(860, Math.max(680, mainInfo.bottomY - 56));
          ctx.save();
          ctx.fillStyle = "#b91c1c";
          ctx.strokeStyle = "#fca5a5";
          ctx.lineWidth = 2;
          roundRectPath(ctx, sealX, sealY, 54, 72, 6);
          ctx.fill(); ctx.stroke();
          ctx.font = "700 22px \"Kaiti SC\", \"Songti SC\", serif";
          ctx.fillStyle = "#fef3c7";
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText("词", sealX + 27, sealY + 22);
          ctx.fillText("动", sealX + 27, sealY + 50);
          ctx.restore();
        }
  
        if (next1 && next1.text) drawVerticalColumn(next1.text, 665 + ox * 0.4 + slideX, 155 + oy, 760, 62, fullBg ? 0.60 : 0.78, false, 0);
        if (next2 && next2.text) drawVerticalColumn(next2.text, 335 + ox * 0.3 + slideX, 185 + oy, 720, 50, fullBg ? 0.25 : 0.42, false, 0);
      } else {
        // English / non-CJK fallback in full-screen horizontal gold scroll layout
        var gm = fitSingle(line.text, 108, 1560, false);
        var gx0 = 960 - gm.width / 2 + ox, gy0 = 540 + oy;
        var gf = makeSweepFill(gx0, gy0 - gm.size / 2, gx0, gy0 + gm.size / 2, [[0, "#fff8dc"], [0.5, fillColor], [1, "#c8861e"]]);
        drawSweptText(line.text, gx0, gy0, gm.size, gm.width, lineP, "rgba(244,232,208,0.55)", gf, fillColor, 24 * k, "rgba(12,9,6,0.85)", Math.max(5, outlineW), false);
      }
      return boxes;
    }

    // =========================================================================
    // 6. 赛博霓虹全屏 (club_fs_cyber_matrix) — 3D透视网格 + 上下双排频谱 + 电音大字
    // =========================================================================
    if (effectId === "club_fs_cyber_matrix") {
      if (fullBg) {
        var cbg = ctx.createLinearGradient(0, 0, 0, 1080);
        cbg.addColorStop(0, "#030714");
        cbg.addColorStop(0.54, "#0b0824");
        cbg.addColorStop(0.70, "#190836");
        cbg.addColorStop(1, "#040610");
        ctx.fillStyle = cbg;
        ctx.fillRect(0, 0, 1920, 1080);

        // Horizon neon sun glow
        drawSoftGlowOrb(ctx, 960, 690, 620, "rgba(236,72,153,0.44)", "rgba(56,189,248,0.16)", 0.95);
        drawSoftGlowOrb(ctx, 320, 260, 480, "rgba(0,245,255,0.28)", "rgba(124,58,237,0.10)", 0.9);

        // 3D perspective moving cyber floor grid (y = 700..1080)
        ctx.save();
        var horY = 700;
        ctx.beginPath();
        ctx.rect(0, horY, 1920, 380);
        ctx.clip();
        ctx.strokeStyle = "rgba(0,245,255,0.28)";
        ctx.lineWidth = 1.6;
        // Perspective vertical rays
        for (var gv = -12; gv <= 12; gv++) {
          ctx.beginPath();
          ctx.moveTo(960 + gv * 68, horY);
          ctx.lineTo(960 + gv * 310, 1080);
          ctx.stroke();
        }
        // Advancing horizontal depth lines
        for (var gh = 0; gh < 12; gh++) {
          var prog = ((gh / 12) + (time * 0.42)) % 1;
          var yy = horY + Math.pow(prog, 2.2) * 380;
          ctx.strokeStyle = "rgba(236,72,153," + (0.12 + prog * 0.36).toFixed(3) + ")";
          ctx.beginPath();
          ctx.moveTo(0, yy);
          ctx.lineTo(1920, yy);
          ctx.stroke();
        }
        ctx.restore();

        // Horizon glowing laser line
        ctx.save();
        var horG = ctx.createLinearGradient(0, horY, 1920, horY);
        horG.addColorStop(0, "rgba(0,245,255,0)");
        horG.addColorStop(0.5, "#00f5ff");
        horG.addColorStop(1, "rgba(236,72,153,0)");
        ctx.fillStyle = horG;
        ctx.fillRect(0, horY - 1.5, 1920, 3);
        ctx.restore();

        // Subtle scanlines
        ctx.save();
        ctx.fillStyle = "rgba(255,255,255,0.025)";
        for (var sl = 0; sl < 1080; sl += 8) ctx.fillRect(0, sl, 1920, 1);
        ctx.restore();
        drawVignette(ctx, 0.52);
      }

      // Top & bottom symmetrical 44-bar full-width neon spectrum
      var nBars = 44;
      var slotW = 1800 / nBars;
      ctx.save();
      for (var ci = 0; ci < nBars; ci++) {
        var distCenter = Math.abs(ci - (nBars - 1) / 2) / (nBars / 2);
        var amp = (0.28 + 0.72 * Math.pow(0.5 + 0.5 * Math.sin(ci * 0.62 + time * 6.4 + Math.cos(ci * 0.28 - time * 3.8)), 2)) * (1 - distCenter * 0.35);
        var bh = (18 + amp * 135 * k) * (0.88 + 0.28 * beatWave);
        var bx0 = 60 + ci * slotW + 4;
        var bw = Math.max(8, slotW - 10);
        // Bottom bar
        var bgBot = ctx.createLinearGradient(0, 1060 - bh, 0, 1060);
        bgBot.addColorStop(0, fillColor);
        bgBot.addColorStop(0.55, "#8b5cf6");
        bgBot.addColorStop(1, "#ec4899");
        ctx.globalAlpha = fullBg ? 0.78 : 0.68;
        ctx.fillStyle = bgBot;
        roundRectPath(ctx, bx0, 1060 - bh, bw, bh, 4);
        ctx.fill();
        // Top mirror bar (shorter)
        var th = bh * 0.58;
        var bgTop = ctx.createLinearGradient(0, 20, 0, 20 + th);
        bgTop.addColorStop(0, "#ec4899");
        bgTop.addColorStop(1, fillColor);
        ctx.globalAlpha = fullBg ? 0.55 : 0.48;
        ctx.fillStyle = bgTop;
        roundRectPath(ctx, bx0, 20, bw, th, 4);
        ctx.fill();
      }
      ctx.restore();

      // Previous line top-left cyber HUD
      if (prev1 && prev1.text) {
        var cpm = fitSingle(prev1.text, 44, 1360, false);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.44 : 0.68;
        ctx.font = fontSpec(cpm.size);
        ctx.fillStyle = "#67e8f9";
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillText("//  " + prev1.text, 120 + ox * 0.4, 235 + oy);
        ctx.restore();
      }

      // Main giant cyber neon lyric in center with subtle entry glitch split
      var cm = fitSingle(line.text, Math.max(108, Math.min(144, style.size * 1.42)), 1620, true);
      var cx0 = 960 - cm.width / 2 + ox;
      var cy0 = 490 + oy;
      var glitchAmt = (attack > 0.12 ? attack * 16 : (beatWave > 0.75 ? beatWave * 5 : 0)) * k;

      // Framing cyber brackets around center lyric
      ctx.save();
      ctx.strokeStyle = "rgba(0,245,255,0.45)";
      ctx.lineWidth = 3;
      var bPadX = Math.min(820, cm.width / 2 + 64), bPadY = cm.size * 0.76;
      ctx.beginPath();
      ctx.moveTo(960 - bPadX + 36, cy0 - bPadY); ctx.lineTo(960 - bPadX, cy0 - bPadY);
      ctx.lineTo(960 - bPadX, cy0 + bPadY); ctx.lineTo(960 - bPadX + 36, cy0 + bPadY);
      ctx.moveTo(960 + bPadX - 36, cy0 - bPadY); ctx.lineTo(960 + bPadX, cy0 - bPadY);
      ctx.lineTo(960 + bPadX, cy0 + bPadY); ctx.lineTo(960 + bPadX - 36, cy0 + bPadY);
      ctx.stroke();
      ctx.restore();

      if (glitchAmt > 0.6) {
        ctx.save();
        ctx.font = "italic " + fontSpec(cm.size);
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.globalAlpha = 0.65;
        ctx.fillStyle = "#ff2a85";
        ctx.fillText(line.text, cx0 - glitchAmt, cy0 - glitchAmt * 0.25);
        ctx.fillStyle = "#00f5ff";
        ctx.fillText(line.text, cx0 + glitchAmt, cy0 + glitchAmt * 0.25);
        ctx.restore();
      }
      var cFill = makeSweepFill(cx0, cy0 - cm.size / 2, cx0 + cm.width, cy0 + cm.size / 2, [
        [0, "#00f5ff"],
        [0.5, "#ffffff"],
        [1, "#ff4ad8"]
      ]);
      drawSweptText(
        line.text, cx0, cy0, cm.size, cm.width, lineP,
        "rgba(207,250,254,0.52)", cFill, fillColor, 32 * k,
        "#040814", Math.max(8, outlineW + 3), true
      );

      // Next line bottom-right cyber HUD
      if (next1 && next1.text) {
        var cnm = fitSingle(next1.text, 52, 1380, false);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.64 : 0.82;
        ctx.font = fontSpec(cnm.size);
        ctx.fillStyle = "#f9a8d4";
        ctx.textAlign = "right"; ctx.textBaseline = "middle";
        if (!fullBg) {
          ctx.lineWidth = 4; ctx.strokeStyle = "rgba(4,8,18,0.86)";
          ctx.strokeText(next1.text + "  //", 1800 + ox * 0.4, 775 + oy);
        }
        ctx.fillText(next1.text + "  //", 1800 + ox * 0.4, 775 + oy);
        ctx.restore();
      }
      return boxes;
    }

    // =========================================================================
    // 7. 港风霓虹满屏 (club_fs_hk_neon_street) — 王家卫电影霓虹 + 竖排港式灯牌 + 细雨
    // =========================================================================
    if (effectId === "club_fs_hk_neon_street") {
      if (fullBg) {
        var hbg = ctx.createLinearGradient(0, 0, 1920, 1080);
        hbg.addColorStop(0, "#090711");
        hbg.addColorStop(0.48, "#170a18");
        hbg.addColorStop(1, "#071318");
        ctx.fillStyle = hbg;
        ctx.fillRect(0, 0, 1920, 1080);

        // Wong Kar-wai neon mood washes (crimson + emerald teal + amber)
        drawSoftGlowOrb(ctx, 420 + Math.sin(time * 0.3) * 80, 380, 680, "rgba(255,40,95,0.44)", "rgba(190,18,60,0.16)", 0.95);
        drawSoftGlowOrb(ctx, 1520 + Math.cos(time * 0.28) * 90, 680, 740, "rgba(16,185,129,0.34)", "rgba(6,95,70,0.12)", 0.92);
        drawSoftGlowOrb(ctx, 1180, 240, 520, "rgba(251,146,60,0.28)", "rgba(234,88,12,0.08)", 0.85);

        // Soft diagonal city rain streaks
        ctx.save();
        ctx.strokeStyle = "rgba(255,235,245,0.14)";
        ctx.lineWidth = 1.5;
        for (var rni = 0; rni < 36; rni++) {
          var rnx = (hash(rni * 19.3) * 2100 - (time * (220 + (rni % 4) * 60)) % 2100 + 2100) % 2100 - 90;
          var rny = (hash(rni * 37.1) * 1200 + (time * (480 + (rni % 3) * 110)) % 1200) % 1200 - 60;
          ctx.beginPath();
          ctx.moveTo(rnx, rny);
          ctx.lineTo(rnx - 14, rny + 46);
          ctx.stroke();
        }
        ctx.restore();
        drawVignette(ctx, 0.62);
      }

      // Film top/bottom dark bars
      if (fullBg) {
        ctx.fillStyle = "rgba(4,4,8,0.72)";
        ctx.fillRect(0, 0, 1920, 76);
        ctx.fillRect(0, 1004, 1920, 76);
      }

      // Left classic vertical Hong Kong neon signboard
      var flicker = 0.86 + 0.14 * Math.sin(time * 13.7 + Math.sin(time * 3.1) * 4);
      var signX = 115 + ox * 0.3, signY = 178 + oy * 0.4, signW = 136, signH = 660;
      ctx.save();
      ctx.globalAlpha = fullBg ? flicker : 0.82 * flicker;
      ctx.fillStyle = "rgba(18,6,16,0.72)";
      ctx.strokeStyle = fillColor;
      ctx.lineWidth = 4;
      ctx.shadowColor = fillColor;
      ctx.shadowBlur = 26;
      roundRectPath(ctx, signX, signY, signW, signH, 18);
      ctx.fill(); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(45,212,191,0.72)";
      ctx.lineWidth = 2;
      roundRectPath(ctx, signX + 12, signY + 12, signW - 24, signH - 24, 12);
      ctx.stroke();

      // Vertical signboard characters
      var signChars = ["港", "風", "金", "曲", "現", "場"];
      ctx.font = "700 44px \"Songti SC\", \"PingFang TC\", serif";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.shadowColor = "#ff4d7d";
      ctx.shadowBlur = 18;
      ctx.fillStyle = "#fff1f5";
      for (var sci = 0; sci < signChars.length; sci++) {
        ctx.fillText(signChars[sci], signX + signW / 2, signY + 76 + sci * 102);
      }
      ctx.restore();

      // Main dramatic two-tier HK neon split lyrics on center-right
      var hParts = splitTwoHalves(line.text);
      var hTop = hParts[0], hBot = hParts[1] || "";
      var hPunch = 1 + 0.08 * attack * k;

      ctx.save();
      ctx.translate(1090 + ox * 0.7, 505 + oy);
      ctx.scale(hPunch, hPunch);

      var hm1 = fitSingle(hTop, hBot ? 132 : 146, 1380, false);
      var hx1 = -hm1.width / 2 - (hBot ? 55 : 0);
      var hy1 = hBot ? -96 : 0;
      var hp1 = hBot ? Math.min(1, lineP * 1.95) : lineP;

      // Retro double red offset shadow
      ctx.save();
      ctx.font = fontSpec(hm1.size);
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillStyle = "rgba(255,40,95,0.45)";
      ctx.fillText(hTop, hx1 + 8, hy1 + 8);
      ctx.restore();

      var hf1 = makeSweepFill(hx1, hy1 - hm1.size / 2, hx1, hy1 + hm1.size / 2, [
        [0, "#ffffff"],
        [0.6, "#ffe4ec"],
        [1, "#fda4af"]
      ]);
      drawSweptText(
        hTop, hx1, hy1, hm1.size, hm1.width, hp1,
        "rgba(255,235,240,0.52)", hf1, "#ff3366", 30 * k,
        "#24040f", Math.max(8, outlineW + 2), false
      );

      if (hBot) {
        var hm2 = fitSingle(hBot, 118, 1360, false);
        var hx2 = -hm2.width / 2 + 85;
        var hy2 = 96;
        var hp2 = Math.max(0, Math.min(1, (lineP - 0.45) / 0.55));
        // Emerald neon rim shadow
        ctx.save();
        ctx.font = fontSpec(hm2.size);
        ctx.textAlign = "left"; ctx.textBaseline = "middle";
        ctx.fillStyle = "rgba(45,212,191,0.34)";
        ctx.fillText(hBot, hx2 - 7, hy2 + 7);
        ctx.restore();

        var hf2 = makeSweepFill(hx2, hy2 - hm2.size / 2, hx2, hy2 + hm2.size / 2, [
          [0, "#fde68a"],
          [0.45, fillColor],
          [1, "#ff1e56"]
        ]);
        drawSweptText(
          hBot, hx2, hy2, hm2.size, hm2.width, hp2,
          "rgba(255,180,200,0.48)", hf2, fillColor, 34 * k,
          "#21030d", Math.max(8, outlineW + 2), false
        );
      }
      ctx.restore();

      // Bottom movie subtitle style next line + retro film timecode
      if (next1 && next1.text) {
        var hnm = fitSingle(next1.text, 46, 1280, false);
        ctx.save();
        ctx.font = fontSpec(hnm.size);
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.lineWidth = 5; ctx.strokeStyle = "rgba(10,4,12,0.86)";
        ctx.strokeText(next1.text, 1085 + ox * 0.4, 868 + oy);
        ctx.fillStyle = "rgba(253,230,138,0.84)";
        ctx.fillText(next1.text, 1085 + ox * 0.4, 868 + oy);
        ctx.restore();
      }
      ctx.save();
      ctx.font = "600 18px monospace";
      ctx.fillStyle = "rgba(253,230,138,0.68)";
      ctx.textAlign = "right"; ctx.textBaseline = "middle";
      ctx.fillText("HK NEON  ·  24FPS  ·  LIVE", 1845, 1042);
      ctx.restore();
      return boxes;
    }

    // =========================================================================
    // 8. 潮牌气泡卡点 (club_fs_pop_stickers) — 逐词弹跳潮牌色块贴纸铺满画面
    // =========================================================================
    if (effectId === "club_fs_pop_stickers") {
      if (fullBg) {
        var pbg = ctx.createLinearGradient(0, 0, 1920, 1080);
        pbg.addColorStop(0, "#100c24");
        pbg.addColorStop(0.5, "#191136");
        pbg.addColorStop(1, "#0b1429");
        ctx.fillStyle = pbg;
        ctx.fillRect(0, 0, 1920, 1080);

        drawSoftGlowOrb(ctx, 960, 540, 740, "rgba(139,92,246,0.34)", "rgba(236,72,153,0.14)", 0.95);

        // Pop-art halftone dot grid in corners
        ctx.save();
        ctx.fillStyle = "rgba(253,224,71,0.16)";
        for (var dx = 0; dx < 8; dx++) {
          for (var dy = 0; dy < 5; dy++) {
            ctx.beginPath(); ctx.arc(84 + dx * 32, 92 + dy * 32, 4, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.arc(1836 - dx * 32, 988 - dy * 32, 4, 0, Math.PI * 2); ctx.fill();
          }
        }
        // Floating pop geometric shapes (circles, rings, lightning crosses)
        var shapes = [
          { x: 240, y: 780, r: 62, col: "#f43f5e", kind: 0 },
          { x: 1680, y: 240, r: 74, col: "#38bdf8", kind: 0 },
          { x: 1580, y: 820, r: 50, col: "#fde047", kind: 1 },
          { x: 340, y: 240, r: 44, col: "#a78bfa", kind: 1 }
        ];
        for (var shi = 0; shi < shapes.length; shi++) {
          var sh = shapes[shi];
          ctx.save();
          ctx.translate(sh.x + Math.sin(time * 1.1 + shi) * 26, sh.y + Math.cos(time * 0.9 + shi) * 20);
          ctx.rotate(time * (shi % 2 === 0 ? 0.5 : -0.4));
          ctx.globalAlpha = 0.28 + 0.14 * beatWave;
          ctx.strokeStyle = sh.col;
          ctx.lineWidth = 7;
          if (sh.kind === 0) {
            ctx.beginPath(); ctx.arc(0, 0, sh.r, 0, Math.PI * 2); ctx.stroke();
          } else {
            ctx.strokeRect(-sh.r / 2, -sh.r / 2, sh.r, sh.r);
          }
          ctx.restore();
        }
        ctx.restore();
        drawVignette(ctx, 0.48);
      }

      // Build 2..4 punchy word-chunk stickers from line.words or Segmenter
      var chunks = [];
      if (Array.isArray(line.words) && line.words.length >= 2) {
        for (var wi2 = 0; wi2 < line.words.length; wi2++) {
          var wt = String(line.words[wi2].text || "").trim();
          if (wt) chunks.push(wt);
        }
      } else if (wordSegments) {
        var rawSegs = [];
        for (var sg of wordSegments.segment(String(line.text || ""))) {
          if (sg.segment.trim()) rawSegs.push(sg.segment.trim());
        }
        // Merge very short single-char segments into 2..4 punchy stickers
        var accStr = "";
        for (var rs = 0; rs < rawSegs.length; rs++) {
          accStr += rawSegs[rs];
          if (Array.from(accStr).length >= 2 || rs === rawSegs.length - 1) {
            chunks.push(accStr);
            accStr = "";
          }
        }
      }
      if (!chunks.length) chunks = [line.text || ""];
      while (chunks.length > 4) {
        var last = chunks.pop();
        chunks[chunks.length - 1] += last;
      }

      // Sticker color themes: [bgFill, textFill, borderCol]
      var themes = [
        [fillColor, "#0f172a", "#ffffff"],
        ["#ff3b9a", "#ffffff", "#fef08a"],
        ["#22d3ee", "#0b1120", "#ffffff"],
        ["#ffffff", "#111827", "#a855f7"]
      ];
      var stickerSz = chunks.length <= 2 ? 124 : (chunks.length === 3 ? 104 : 92);
      var totalRowW = 0;
      var measured = [];
      for (var mci = 0; mci < chunks.length; mci++) {
        var mm = fitSingle(chunks[mci], stickerSz, 520, false);
        var padX = 44, padY = 26;
        var cardW2 = mm.width + padX * 2;
        var cardH2 = mm.size + padY * 2;
        measured.push({ text: chunks[mci], sz: mm.size, w: mm.width, cardW: cardW2, cardH: cardH2 });
        totalRowW += cardW2;
      }
      var gapX = 28;
      totalRowW += gapX * Math.max(0, measured.length - 1);
      var scaleRow = totalRowW > 1720 ? 1720 / totalRowW : 1;

      ctx.save();
      ctx.translate(960 + ox, 520 + oy);
      ctx.scale(scaleRow, scaleRow);
      var curX = -totalRowW / 2;
      for (var sti2 = 0; sti2 < measured.length; sti2++) {
        var item = measured[sti2];
        var segStart = sti2 / measured.length;
        var segEnd = (sti2 + 1) / measured.length;
        var isLit = lineP >= segStart - 0.03;
        var isCurrent = lineP >= segStart && lineP <= segEnd + 0.06;
        var localP = Math.max(0, Math.min(1, (lineP - segStart) / Math.max(0.08, segEnd - segStart)));
        var bounce = isCurrent ? (1 + 0.14 * Math.sin(localP * Math.PI) * k) : (isLit ? 1.02 : 0.92);
        var tilt = (sti2 % 2 === 0 ? -1 : 1) * (0.055 + (sti2 % 3) * 0.015);
        var yJitter = (sti2 % 2 === 0 ? -36 : 42);
        var centerX = curX + item.cardW / 2;
        var thm = themes[(sti2 + Math.max(0, lineIdx)) % themes.length];

        ctx.save();
        ctx.translate(centerX, yJitter);
        ctx.rotate(tilt);
        ctx.scale(bounce, bounce);

        // Hard pop-art offset drop shadow
        ctx.fillStyle = "#050711";
        roundRectPath(ctx, -item.cardW / 2 + 12, -item.cardH / 2 + 14, item.cardW, item.cardH, 26);
        ctx.fill();

        // Sticker body
        ctx.fillStyle = isLit ? thm[0] : "rgba(30,41,70,0.82)";
        ctx.strokeStyle = isLit ? thm[2] : "rgba(148,163,196,0.45)";
        ctx.lineWidth = isCurrent ? 7 : 4;
        if (isCurrent) { ctx.shadowColor = thm[0]; ctx.shadowBlur = 28 * k; }
        roundRectPath(ctx, -item.cardW / 2, -item.cardH / 2, item.cardW, item.cardH, 26);
        ctx.fill(); ctx.stroke();
        ctx.shadowBlur = 0;

        // Text inside sticker
        ctx.font = fontSpec(item.sz);
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillStyle = isLit ? thm[1] : "rgba(226,232,240,0.68)";
        ctx.fillText(item.text, 0, 2);
        ctx.restore();

        boxes.push({ x: 960 + curX * scaleRow, y: 520 + (yJitter - item.cardH / 2) * scaleRow, width: item.cardW * scaleRow, height: item.cardH * scaleRow, text: item.text });
        curX += item.cardW + gapX;
      }
      ctx.restore();

      // Top & bottom playful context ribbons
      if (prev1 && prev1.text) {
        var ppm = fitSingle(prev1.text, 40, 1400, false);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.45 : 0.72;
        ctx.font = fontSpec(ppm.size);
        ctx.fillStyle = "#c4b5fd";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(prev1.text, 960 + ox * 0.4, 210 + oy);
        ctx.restore();
      }
      if (next1 && next1.text) {
        var pnm = fitSingle(next1.text, 46, 1440, false);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.72 : 0.88;
        ctx.font = fontSpec(pnm.size);
        ctx.fillStyle = "#fef08a";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        if (!fullBg) { ctx.lineWidth = 5; ctx.strokeStyle = "rgba(8,10,20,0.88)"; ctx.strokeText("▸ " + next1.text, 960 + ox * 0.4, 860 + oy); }
        ctx.fillText("▸ " + next1.text, 960 + ox * 0.4, 860 + oy);
        ctx.restore();
      }
      return boxes;
    }

    // =========================================================================
    // 9. 电影剧照宽屏 (club_fs_cinema_widescreen) — 丁达尔暖光束 + 2.39:1宽银幕 + 电影大字
    // =========================================================================
    if (effectId === "club_fs_cinema_widescreen") {
      if (fullBg) {
        var fbg = ctx.createLinearGradient(0, 0, 1920, 1080);
        fbg.addColorStop(0, "#0b0f18");
        fbg.addColorStop(0.5, "#16141a");
        fbg.addColorStop(1, "#090b12");
        ctx.fillStyle = fbg;
        ctx.fillRect(0, 0, 1920, 1080);

        // Warm Tyndall volumetric light rays slanting from top-left
        ctx.save();
        for (var ti = 0; ti < 3; ti++) {
          var tx = 180 + ti * 340 + Math.sin(time * 0.35 + ti) * 70;
          var rayG = ctx.createLinearGradient(tx, 0, tx + 420, 1080);
          rayG.addColorStop(0, "rgba(243,203,115,0.22)");
          rayG.addColorStop(0.6, "rgba(243,203,115,0.06)");
          rayG.addColorStop(1, "rgba(243,203,115,0)");
          ctx.fillStyle = rayG;
          ctx.beginPath();
          ctx.moveTo(tx, 0); ctx.lineTo(tx + 190, 0);
          ctx.lineTo(tx + 680, 1080); ctx.lineTo(tx + 340, 1080);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();

        drawSoftGlowOrb(ctx, 960, 500, 680, "rgba(243,203,115,0.22)", "rgba(180,130,60,0.07)", 0.95);

        // Drifting golden dust motes
        for (var dmi = 0; dmi < 34; dmi++) {
          var dmx = (hash(dmi * 21.7) * 1920 + Math.sin(time * 0.45 + dmi) * 55 + 1920) % 1920;
          var dmy = (hash(dmi * 41.3) * 860 + 110 + Math.cos(time * 0.38 + dmi * 1.3) * 35);
          var dma = 0.16 + 0.52 * (0.5 + 0.5 * Math.sin(time * 1.9 + dmi * 2.3));
          ctx.fillStyle = dmi % 3 === 0 ? "#fef3c7" : fillColor;
          ctx.globalAlpha = dma;
          ctx.beginPath();
          ctx.arc(dmx, dmy, 1.5 + (dmi % 3) * 1.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        drawVignette(ctx, 0.62);

        // 2.39:1 Cinema letterbox bars + ultra-thin champagne gold trim
        ctx.fillStyle = "#040508";
        ctx.fillRect(0, 0, 1920, 118);
        ctx.fillRect(0, 962, 1920, 118);
        ctx.fillStyle = "rgba(243,203,115,0.28)";
        ctx.fillRect(0, 118, 1920, 1.5);
        ctx.fillRect(0, 961, 1920, 1.5);

        ctx.font = "600 17px \"Songti SC\", serif";
        ctx.fillStyle = "rgba(243,203,115,0.68)";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("C I N E M A   S O U N D T R A C K   ·   L I V E", 960, 62);
      }

      // Faint poetic echo of previous line in upper space
      if (prev1 && prev1.text) {
        var fpm = fitSingle(prev1.text, 52, 1460, false);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.30 : 0.48;
        ctx.font = fontSpec(fpm.size);
        ctx.fillStyle = "#d6ccb8";
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText(prev1.text, 960 + ox * 0.4, 305 + oy);
        ctx.restore();
      }

      // Main refined cinema centerpiece lyric with gentle focus push-in
      var fScale = 0.96 + 0.04 * easeIn + 0.02 * lineP;
      var fm2 = fitSingle(line.text, Math.max(96, Math.min(118, style.size * 1.2)), 1580, false);
      ctx.save();
      ctx.translate(960 + ox, 510 + oy);
      ctx.scale(fScale, fScale);
      var fFill = makeSweepFill(-fm2.width / 2, -fm2.size / 2, fm2.width / 2, fm2.size / 2, [
        [0, "#fffdf5"],
        [0.5, fillColor],
        [1, "#d9a043"]
      ]);
      drawSweptText(
        line.text, -fm2.width / 2, 0, fm2.size, fm2.width, lineP,
        "rgba(235,226,208,0.46)", fFill, fillColor, 26 * k,
        fullBg ? "rgba(10,8,6,0.52)" : "rgba(6,5,4,0.88)",
        fullBg ? 4 : Math.max(6, outlineW), false
      );
      ctx.restore();

      // Thin champagne divider line with moving diamond star
      var divW = 720, divY = 640 + oy;
      ctx.save();
      var dg = ctx.createLinearGradient(960 - divW / 2, divY, 960 + divW / 2, divY);
      dg.addColorStop(0, "rgba(243,203,115,0)");
      dg.addColorStop(0.5, "rgba(243,203,115,0.62)");
      dg.addColorStop(1, "rgba(243,203,115,0)");
      ctx.fillStyle = dg;
      ctx.fillRect(960 - divW / 2, divY, divW, 2);
      drawFourPointStar(ctx, 960 - divW / 2 + divW * lineP, divY + 1, 11, 0.9, "#fef3c7");
      ctx.restore();

      // Next line warm cinema subtitle below divider
      if (next1 && next1.text) {
        var fnm = fitSingle(next1.text, 54, 1460, false);
        ctx.save();
        ctx.globalAlpha = fullBg ? 0.62 : 0.80;
        ctx.font = fontSpec(fnm.size);
        ctx.textAlign = "center"; ctx.textBaseline = "middle";
        if (!fullBg) { ctx.lineWidth = 4; ctx.strokeStyle = "rgba(6,5,4,0.85)"; ctx.strokeText(next1.text, 960 + ox * 0.4, 755 + oy); }
        ctx.fillStyle = "#efe4cc";
        ctx.fillText(next1.text, 960 + ox * 0.4, 755 + oy);
        ctx.restore();
      }
      return boxes;
    }

    // =========================================================================
    // 10. 浪漫星河情书 (club_fs_starry_dream) — 梦幻星河 + 划过流星 + 樱粉流光星芒
    // =========================================================================
    if (fullBg) {
      var sbg = ctx.createLinearGradient(0, 0, 1920, 1080);
      sbg.addColorStop(0, "#0b061a");
      sbg.addColorStop(0.5, "#1d0c33");
      sbg.addColorStop(1, "#0b1128");
      ctx.fillStyle = sbg;
      ctx.fillRect(0, 0, 1920, 1080);

      // Diagonal Milky Way nebula glow bands
      drawSoftGlowOrb(ctx, 420 + Math.sin(time * 0.3) * 140, 260, 740, "rgba(236,72,153,0.40)", "rgba(168,85,247,0.16)", 0.92);
      drawSoftGlowOrb(ctx, 1040, 560, 760, "rgba(192,132,252,0.32)", "rgba(99,102,241,0.14)", 0.9);
      drawSoftGlowOrb(ctx, 1580 + Math.cos(time * 0.28) * 130, 820, 700, "rgba(56,189,248,0.34)", "rgba(139,92,246,0.14)", 0.92);

      // Twinkling starfield (64 stars)
      for (var sfi = 0; sfi < 64; sfi++) {
        var sfx = hash(sfi * 17.3 + 0.9) * 1920;
        var sfy = hash(sfi * 29.7 + 2.1) * 1080;
        var sfa = 0.2 + 0.75 * (0.5 + 0.5 * Math.sin(time * (1.8 + (sfi % 5) * 0.5) + sfi * 1.7));
        ctx.fillStyle = sfi % 4 === 0 ? "#fbcfe8" : (sfi % 4 === 1 ? "#bae6fd" : "#ffffff");
        ctx.globalAlpha = sfa;
        ctx.beginPath();
        ctx.arc(sfx, sfy, 1.2 + (sfi % 3) * 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 2 gentle shooting stars periodically streaking across the sky
      for (var mti = 0; mti < 2; mti++) {
        var mtCycle = (time * 0.36 + mti * 0.52) % 1;
        if (mtCycle < 0.32) {
          var mtP = mtCycle / 0.32;
          var mx0 = (mti === 0 ? 1580 : 1220) - mtP * 860;
          var my0 = (mti === 0 ? 140 : 260) + mtP * 380;
          ctx.save();
          var mg = ctx.createLinearGradient(mx0, my0, mx0 + 180, my0 - 80);
          mg.addColorStop(0, "rgba(255,255,255,0.92)");
          mg.addColorStop(0.4, "rgba(249,168,212,0.45)");
          mg.addColorStop(1, "rgba(249,168,212,0)");
          ctx.strokeStyle = mg;
          ctx.lineWidth = 3;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(mx0, my0);
          ctx.lineTo(mx0 + 180, my0 - 80);
          ctx.stroke();
          drawFourPointStar(ctx, mx0, my0, 10, Math.sin(mtP * Math.PI), "#ffffff");
          ctx.restore();
        }
      }
      drawVignette(ctx, 0.48);
    }

    // Orbiting romantic four-point sparkles
    for (var rki = 0; rki < 14; rki++) {
      var rkx = 180 + hash(rki * 23.1) * 1560;
      var rky = 160 + hash(rki * 37.9) * 760 + Math.sin(time * 1.3 + rki) * 14;
      var rka = Math.max(0, 0.25 + 0.72 * Math.sin(time * (2.0 + (rki % 4) * 0.45) + rki * 1.9));
      drawFourPointStar(ctx, rkx, rky, 8 + (rki % 4) * 4.5, rka * 0.9, rki % 2 === 0 ? "#fbcfe8" : "#e0f2fe");
    }

    // Floating top-left previous lyric
    if (prev1 && prev1.text) {
      var spm = fitSingle(prev1.text, 48, 1340, true);
      ctx.save();
      ctx.globalAlpha = fullBg ? 0.42 : 0.65;
      ctx.font = "italic " + fontSpec(spm.size);
      ctx.fillStyle = "#fbcfe8";
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillText(prev1.text, 165 + ox * 0.4, 240 + oy);
      ctx.restore();
    }

    // Main romantic centered lyric with dreamy cherry-blossom glow + curved stardust underline
    var sm3 = fitSingle(line.text, Math.max(98, Math.min(122, style.size * 1.24)), 1580, false);
    var sx3 = 960 - sm3.width / 2 + ox;
    var sy3 = 525 + oy + (1 - easeIn) * 28 * k;

    drawSoftGlowOrb(ctx, 960 + ox, sy3, 380, "rgba(255,122,198,0.24)", "rgba(192,132,252,0.08)", fullBg ? 0.9 : 0.45);
    var sFill = makeSweepFill(sx3, sy3 - sm3.size / 2, sx3 + sm3.width, sy3 + sm3.size / 2, [
      [0, "#fff5fb"],
      [0.48, fillColor],
      [1, "#c4b5fd"]
    ]);
    drawSweptText(
      line.text, sx3, sy3, sm3.size, sm3.width, lineP,
      "rgba(255,232,244,0.48)", sFill, fillColor, 30 * k,
      fullBg ? "rgba(24,8,34,0.46)" : "rgba(14,6,22,0.88)",
      fullBg ? 4 : Math.max(6, outlineW), false
    );

    // Gentle glowing arc underline beneath main line
    ctx.save();
    var arcW = Math.min(1080, sm3.width + 160);
    var arcG = ctx.createLinearGradient(960 - arcW / 2, sy3 + 84, 960 + arcW / 2, sy3 + 84);
    arcG.addColorStop(0, "rgba(255,122,198,0)");
    arcG.addColorStop(0.5, "rgba(255,165,220,0.78)");
    arcG.addColorStop(1, "rgba(196,181,253,0)");
    ctx.strokeStyle = arcG;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(960 - arcW / 2 + ox, sy3 + 78);
    ctx.quadraticCurveTo(960 + ox, sy3 + 114, 960 + arcW / 2 + ox, sy3 + 78);
    ctx.stroke();
    drawFourPointStar(ctx, 960 - arcW / 2 + ox + arcW * lineP, sy3 + 78 + 36 * Math.sin(lineP * Math.PI) * 0.5, 13, 0.95, "#ffffff");
    ctx.restore();

    // Floating bottom-right next lyric
    if (next1 && next1.text) {
      var snm = fitSingle(next1.text, 52, 1340, false);
      ctx.save();
      ctx.globalAlpha = fullBg ? 0.58 : 0.78;
      ctx.font = fontSpec(snm.size);
      ctx.textAlign = "right"; ctx.textBaseline = "middle";
      if (!fullBg) { ctx.lineWidth = 4; ctx.strokeStyle = "rgba(14,6,22,0.86)"; ctx.strokeText(next1.text, 1755 + ox * 0.4, 835 + oy); }
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText(next1.text, 1755 + ox * 0.4, 835 + oy);
      ctx.restore();
    }
    return boxes;
  }

  function findClubNextLine(lines, line, displayWindows, time) {
    var idx = lines.indexOf(line);
    if (idx >= 0 && idx + 1 < lines.length) {
      var cand = lines[idx + 1];
      if (cand && cand !== line && cand.text) return cand;
    }
    if (displayWindows && displayWindows.length) {
      for (var i = 0; i < displayWindows.length; i++) {
        var w = displayWindows[i];
        if (w.line && w.line !== line && w.line.start >= line.start && time >= w.start && time < w.end) return w.line;
      }
    }
    return null;
  }
  function drawSparkStar(ctx, sx, sy, radius, color, alpha) {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(sx, sy - radius);
    ctx.quadraticCurveTo(sx, sy, sx + radius, sy);
    ctx.quadraticCurveTo(sx, sy, sx, sy + radius);
    ctx.quadraticCurveTo(sx, sy, sx - radius, sy);
    ctx.quadraticCurveTo(sx, sy, sx, sy - radius);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  function paintClub(canvas, lines, input, time, settings, preset, displayWindows) {
    var effectId = preset.id;
    var def = clubDefaults[effectId] || {};
    var style = styleCore.apply(Object.assign({}, input, def), Object.assign({}, settings, { effect: effectId }));
    var ctx = canvas.getContext("2d");
    var win = phrase(lines, style, time, displayWindows);
    ctx.clearRect(0, 0, 1920, 1080);
    canvas.setAttribute("aria-label", win && win.line ? win.line.text : "当前没有歌词");
    if (!win || !win.line) return [];

    var line = win.line;
    var nextLine = findClubNextLine(lines, line, displayWindows, time);
    var age = Math.max(0, time - line.start);
    var dur = Math.max(0.25, line.end - line.start);
    var lineP = styleCore.progress(line, time);
    var rawIntensity = Number.isFinite(Number(settings && settings.intensity)) ? Math.max(0, Math.min(1, Number(settings.intensity))) : 0.5;
    var k = 0.35 + 0.65 * rawIntensity;
    var font = (settings && settings.style && settings.style.font) || style.font || preset.font || "PingFang SC";
    if (typeof document !== "undefined" && !fontRequests.has(font)) {
      fontRequests.add(font);
      if (document.fonts && typeof document.fonts.load === "function") {
        document.fonts.load('700 95px "' + font + '"').catch(function() {});
      }
    }
    var fontSpec = function(px) { return '700 ' + px + 'px "' + font + '", "PingFang SC", sans-serif'; };

    var attack = Math.pow(Math.max(0, 1 - Math.min(1, age / 0.36)), 3);
    var beatWave = Math.pow(Math.max(0, Math.cos(time * Math.PI * 2.13)), 8);
    var baseColor = style.base || def.base || "#ffffff";
    var fillColor = style.fill || def.fill || "#ffe44d";
    var outlineColor = style.outline || "#090c14";
    var outlineW = Math.max(2, (Number(style.outlineWidth) || 3) * 2);

    var makeSweepFill = function(x0, y0, x1, y1, defaultStops) {
      if (style.gradient && Array.isArray(style.gradientColors) && style.gradientColors.length >= 3) {
        var ug = ctx.createLinearGradient(x0, y0, x1, y1);
        ug.addColorStop(0, style.gradientColors[0]);
        ug.addColorStop(0.5, style.gradientColors[1]);
        ug.addColorStop(1, style.gradientColors[2]);
        return ug;
      }
      if (defaultStops && defaultStops.length) {
        var g = ctx.createLinearGradient(x0, y0, x1, y1);
        for (var si = 0; si < defaultStops.length; si++) g.addColorStop(defaultStops[si][0], defaultStops[si][1]);
        return g;
      }
      return fillColor;
    };

    var boxes = [];
    if (effectId.indexOf("club_fs_") === 0) {
      return paintFullscreenJianying(ctx, {
        effectId: effectId,
        canvas: canvas,
        lines: lines,
        line: line,
        lineIdx: lines.indexOf(line),
        prevLine: findClubPrevLine(lines, line),
        nextLine: nextLine,
        time: time,
        age: age,
        lineP: lineP,
        k: k,
        attack: attack,
        beatWave: beatWave,
        style: style,
        fontSpec: fontSpec,
        baseColor: baseColor,
        fillColor: fillColor,
        outlineColor: outlineColor,
        outlineW: outlineW,
        makeSweepFill: makeSweepFill,
        win: win
      });
    }
    ctx.save();
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.lineJoin = "round";

    // Special vertical right-side layout for 国潮竖排金墨
    if (effectId === "club_guochao_ink") {
      var glyphs = Array.from(line.text);
      var hasHan = /[\u4e00-\u9fff]/.test(line.text);
      if (hasHan || glyphs.length <= 20) {
        var split = glyphs.length > 10 ? Math.ceil(glyphs.length / 2) : glyphs.length;
        var cols = glyphs.length > 10 ? 2 : 1;
        var gSize = Math.min(Math.max(54, style.size * 1.12), 700 / Math.max(1, split));
        var stepY = gSize * 1.14;
        var colGap = gSize * 1.38;
        var anchorX = Math.max(1220, Math.min(1680, 1520 + style.offsetX * 0.7));
        var colHeight = split * stepY;
        var topY = Math.max(130, Math.min(920 - colHeight, 520 - colHeight / 2 + style.offsetY * 0.45));
        var ribbonW = cols * colGap + 88;
        var ribbonX = anchorX - (cols - 1) * colGap - ribbonW / 2 + (cols - 1) * colGap * 0.5;
        var ribbonY = topY - 46;
        var ribbonH = colHeight + 116;

        ctx.save();
        var enterEase = 1 - Math.pow(1 - Math.min(1, age / 0.48), 3);
        ctx.globalAlpha *= 0.3 + 0.7 * enterEase;
        ctx.translate(0, (1 - enterEase) * 28 * k);
        // Translucent ink-wash ribbon backdrop
        var inkGrad = ctx.createLinearGradient(ribbonX, ribbonY, ribbonX, ribbonY + ribbonH);
        inkGrad.addColorStop(0, "rgba(18, 12, 10, 0.12)");
        inkGrad.addColorStop(0.14, "rgba(18, 12, 10, 0.72)");
        inkGrad.addColorStop(0.86, "rgba(18, 12, 10, 0.76)");
        inkGrad.addColorStop(1, "rgba(18, 12, 10, 0.16)");
        ctx.fillStyle = inkGrad;
        roundRectPath(ctx, ribbonX, ribbonY, ribbonW, ribbonH, 16);
        ctx.fill();
        ctx.strokeStyle = "rgba(243, 198, 95, 0.42)";
        ctx.lineWidth = 2;
        roundRectPath(ctx, ribbonX + 6, ribbonY + 12, ribbonW - 12, ribbonH - 24, 12);
        ctx.stroke();

        // Next line muted left column
        if (nextLine) {
          var nextGlyphs = Array.from(nextLine.text).slice(0, 12);
          var nSize = Math.min(34, gSize * 0.54);
          var nX = ribbonX - 46;
          var nTop = topY + 24;
          ctx.font = fontSpec(nSize);
          ctx.textAlign = "center";
          ctx.globalAlpha *= 0.55;
          ctx.fillStyle = "#d9cdb2";
          ctx.strokeStyle = "rgba(10, 8, 6, 0.8)";
          ctx.lineWidth = 4;
          for (var ni = 0; ni < nextGlyphs.length; ni++) {
            var ny = nTop + ni * nSize * 1.15;
            ctx.strokeText(nextGlyphs[ni], nX, ny);
            ctx.fillText(nextGlyphs[ni], nX, ny);
          }
          ctx.globalAlpha /= 0.55;
        }

        // Primary vertical calligraphy glyphs (right-to-left columns)
        ctx.font = fontSpec(gSize);
        ctx.textAlign = "center";
        for (var gi = 0; gi < glyphs.length; gi++) {
          var colIdx = gi < split ? 0 : 1;
          var rowIdx = gi < split ? gi : gi - split;
          var gx = anchorX - colIdx * colGap;
          var gy = topY + rowIdx * stepY + gSize * 0.5;
          var gp = glyphProgress(line, time, style.sweepMode, gi);
          var activeGlow = gp > 0 && gp < 1 ? 1 : 0;
          var gScale = 1 + (activeGlow ? 0.08 * k : 0);
          ctx.save();
          ctx.translate(gx, gy);
          ctx.scale(gScale, gScale);
          ctx.lineWidth = Math.max(3, outlineW);
          ctx.strokeStyle = "#120c07";
          ctx.strokeText(glyphs[gi], 0, 0);
          ctx.fillStyle = baseColor;
          ctx.fillText(glyphs[gi], 0, 0);
          if (gp > 0 && style.sweep) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(-gSize * 0.7, -gSize * 0.6, gSize * 1.4, gSize * 1.2 * gp);
            ctx.clip();
            if (activeGlow) {
              ctx.shadowColor = fillColor;
              ctx.shadowBlur = 18 * k;
            }
            ctx.fillStyle = makeSweepFill(0, -gSize * 0.5, 0, gSize * 0.5, [[0, "#fff2c2"], [0.5, fillColor], [1, "#c88720"]]);
            ctx.fillText(glyphs[gi], 0, 0);
            ctx.restore();
          }
          ctx.restore();
          boxes.push({ x: gx - gSize / 2, y: gy - gSize / 2, width: gSize, height: gSize, text: glyphs[gi] });
        }

        // Crimson seal square accent (音术)
        var sealSize = Math.max(34, Math.min(46, gSize * 0.62));
        var lastColCount = cols === 2 ? Math.max(1, glyphs.length - split) : glyphs.length;
        var sealX = anchorX - (cols - 1) * colGap - sealSize / 2;
        var sealY = Math.min(ribbonY + ribbonH - sealSize - 18, topY + lastColCount * stepY + 12);
        ctx.fillStyle = "#c8232c";
        roundRectPath(ctx, sealX, sealY, sealSize, sealSize, 5);
        ctx.fill();
        ctx.strokeStyle = "#f7d58b";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.font = fontSpec(Math.round(sealSize * 0.42));
        ctx.textAlign = "center";
        ctx.fillStyle = "#fff5e6";
        ctx.fillText("音术", sealX + sealSize / 2, sealY + sealSize / 2 + 1);
        ctx.restore();
        ctx.restore();
        return boxes;
      }
    }

    // Horizontal / Stage Card / Dual-line Club Templates
    var baseSize = Math.max(48, style.size * 1.28);
    if (effectId === "club_jianying_impact") baseSize = Math.max(58, style.size * 1.44);
    if (effectId === "club_cinema_epic") baseSize = Math.max(44, style.size * 1.08);

    var rows = splitClubRows(line, 2);
    ctx.font = fontSpec(baseSize);
    var maxW = effectId === "club_cinema_epic" ? 1320 : 1480;
    var maxMeasured = 1;
    for (var ri = 0; ri < rows.length; ri++) {
      var mw = ctx.measureText(rows[ri]).width;
      if (effectId === "club_cinema_epic") mw *= 1.18;
      if (mw > maxMeasured) maxMeasured = mw;
    }
    var fitted = Math.min(baseSize, baseSize * maxW / maxMeasured, 340 / Math.max(1, rows.length));
    ctx.font = fontSpec(fitted);

    var rowWidths = [];
    var rowMaxW = 0;
    for (var r2 = 0; r2 < rows.length; r2++) {
      var rw = ctx.measureText(rows[r2]).width;
      if (effectId === "club_cinema_epic") rw += Math.max(0, Array.from(rows[r2]).length - 1) * fitted * 0.16;
      rowWidths.push(rw);
      if (rw > rowMaxW) rowMaxW = rw;
    }
    var lineGap = fitted * 1.24;
    var activeBlockH = fitted + (rows.length - 1) * lineGap;
    var nextSize = Math.max(26, Math.min(44, fitted * 0.48));
    var totalH = activeBlockH + (nextLine ? nextSize + 42 : 0);

    var cx = 960 + style.offsetX;
    var cy = 700 + style.offsetY;
    cy = styleCore.positionY(style, totalH / 2, Math.max(110 + totalH / 2, Math.min(960 - totalH / 2, cy)));
    var activeCenterY = nextLine ? cy - (nextSize + 34) / 2 : cy;

    karaoke.applyMotion(ctx, karaoke.animationFrame(win, style, time), cx, cy);

    // Template-specific entrance & stage choreography transforms
    if (effectId === "club_jianying_impact") {
      var spring = 1 + 0.22 * Math.exp(-age * 11) * Math.cos(age * 24) * k;
      ctx.translate(cx, cy);
      ctx.rotate(-0.026 * k);
      ctx.scale(spring, spring);
      ctx.translate(-cx, -cy);
    } else if (effectId === "club_flame_drop") {
      var dropPunch = 1 + (attack * 0.16 + beatWave * 0.045) * k;
      ctx.translate(cx, cy);
      ctx.scale(dropPunch, dropPunch);
      ctx.translate(-cx, -cy);
    } else if (effectId === "club_cyber_spectrum") {
      var cyberPunch = 1 + attack * 0.09 * k;
      ctx.translate(cx, cy);
      ctx.scale(cyberPunch, cyberPunch);
      ctx.translate(-cx, -cy);
    } else if (effectId === "club_cinema_epic") {
      var cinEase = 1 - Math.pow(1 - Math.min(1, age / 0.55), 3);
      ctx.globalAlpha *= 0.25 + 0.75 * cinEase;
      ctx.translate(0, (1 - cinEase) * 18 * k);
    }

    // Background / Stage layers (drawn with paths/rects so exclusion buffer ignores decorative fills)
    var cardW = Math.min(1700, Math.max(rowMaxW + 170, 620));
    var cardH = totalH + 86;
    var cardX = cx - cardW / 2;
    var cardY = cy - cardH / 2;

    if (effectId === "club_cyber_spectrum") {
      var scrim = ctx.createRadialGradient(cx, cy, 60, cx, cy, cardW * 0.65);
      scrim.addColorStop(0, "rgba(4, 10, 28, 0.72)");
      scrim.addColorStop(1, "rgba(4, 10, 28, 0)");
      ctx.fillStyle = scrim;
      ctx.fillRect(cx - cardW * 0.7, cy - cardH, cardW * 1.4, cardH * 2);

      var barCount = 28;
      var specW = Math.min(1560, Math.max(760, rowMaxW + 180));
      var barSlot = specW / barCount;
      var barW = Math.max(8, barSlot * 0.56);
      var specBaseY = activeCenterY + activeBlockH / 2 + 26;
      for (var bi = 0; bi < barCount; bi++) {
        var distNorm = Math.abs(bi - (barCount - 1) / 2) / (barCount / 2);
        var wave = 0.35 + 0.65 * Math.abs(Math.sin(time * 5.4 + bi * 0.65) * Math.cos(time * 2.7 - bi * 0.35));
        var hBar = (14 + (62 + 38 * beatWave) * wave * (1 - distNorm * 0.42)) * k;
        var bx = cx - specW / 2 + bi * barSlot + (barSlot - barW) / 2;
        var ratio = bi / Math.max(1, barCount - 1);
        var barGrad = ctx.createLinearGradient(bx, specBaseY - hBar, bx, specBaseY);
        barGrad.addColorStop(0, ratio < 0.5 ? "#00f5ff" : "#ff2bd6");
        barGrad.addColorStop(1, "rgba(139, 92, 246, 0.25)");
        ctx.save();
        ctx.globalAlpha *= 0.42 + 0.38 * wave;
        ctx.fillStyle = barGrad;
        roundRectPath(ctx, bx, specBaseY - hBar, barW, hBar, 4);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(bx, specBaseY - hBar - 4, barW, 2.5);
        ctx.restore();
      }
    }

    if (effectId === "club_gold_3d") {
      var gScrim = ctx.createRadialGradient(cx, cy, 40, cx, cy, cardW * 0.62);
      gScrim.addColorStop(0, "rgba(18, 11, 3, 0.68)");
      gScrim.addColorStop(1, "rgba(18, 11, 3, 0)");
      ctx.fillStyle = gScrim;
      ctx.fillRect(cx - cardW * 0.7, cy - cardH, cardW * 1.4, cardH * 2);

      // Floating warm gold dust particles
      for (var gpIdx = 0; gpIdx < 22; gpIdx++) {
        var gLife = (time * (0.18 + hash(gpIdx + 3) * 0.22) + hash(gpIdx + 17)) % 1;
        var px = cx + (hash(gpIdx + 31) - 0.5) * (cardW + 140);
        var py = cy + cardH * 0.55 - gLife * (cardH + 110);
        var pr = (1.6 + hash(gpIdx + 47) * 3.2) * (1 - gLife * 0.4);
        var gAlpha = Math.sin(gLife * Math.PI) * 0.75 * k;
        ctx.save();
        ctx.globalAlpha *= gAlpha;
        ctx.fillStyle = gpIdx % 3 === 0 ? "#fff6cc" : "#f7c954";
        ctx.beginPath();
        ctx.arc(px, py, pr, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    if (effectId === "club_hk_neon") {
      var flicker = age < 0.28 ? (Math.sin(age * 85) > -0.2 ? 1 : 0.45) : 0.92 + 0.08 * Math.sin(time * 4.2);
      ctx.save();
      ctx.globalAlpha *= flicker;
      ctx.fillStyle = "rgba(8, 5, 18, 0.66)";
      roundRectPath(ctx, cardX, cardY, cardW, cardH, 24);
      ctx.fill();
      // Alternating hot pink & electric cyan dual-tube border
      ctx.lineWidth = 4;
      ctx.strokeStyle = "#ff2e93";
      ctx.shadowColor = "#ff2e93";
      ctx.shadowBlur = 18 * k;
      ctx.beginPath();
      ctx.moveTo(cardX + 26, cardY);
      ctx.lineTo(cx, cardY);
      ctx.moveTo(cardX, cardY + 26);
      ctx.lineTo(cardX, cardY + cardH - 26);
      ctx.moveTo(cx, cardY + cardH);
      ctx.lineTo(cardX + cardW - 26, cardY + cardH);
      ctx.stroke();

      ctx.strokeStyle = "#24f0ff";
      ctx.shadowColor = "#24f0ff";
      ctx.shadowBlur = 18 * k;
      ctx.beginPath();
      ctx.moveTo(cx, cardY);
      ctx.lineTo(cardX + cardW - 26, cardY);
      ctx.moveTo(cardX + cardW, cardY + 26);
      ctx.lineTo(cardX + cardW, cardY + cardH - 26);
      ctx.moveTo(cardX + 26, cardY + cardH);
      ctx.lineTo(cx, cardY + cardH);
      ctx.stroke();

      // Inner crisp tube
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(255, 242, 250, 0.55)";
      ctx.lineWidth = 1.5;
      roundRectPath(ctx, cardX + 10, cardY + 10, cardW - 20, cardH - 20, 16);
      ctx.stroke();
      ctx.restore();
    }

    if (effectId === "club_aurora_glass") {
      ctx.save();
      var glassGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
      glassGrad.addColorStop(0, "rgba(16, 24, 48, 0.72)");
      glassGrad.addColorStop(0.5, "rgba(10, 16, 34, 0.68)");
      glassGrad.addColorStop(1, "rgba(22, 16, 44, 0.74)");
      ctx.fillStyle = glassGrad;
      roundRectPath(ctx, cardX, cardY, cardW, cardH, 26);
      ctx.fill();

      // Top glass specular sheen
      var sheenGrad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH * 0.45);
      sheenGrad.addColorStop(0, "rgba(255, 255, 255, 0.14)");
      sheenGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = sheenGrad;
      roundRectPath(ctx, cardX + 3, cardY + 3, cardW - 6, cardH * 0.45, 23);
      ctx.fill();

      // Animated aurora border
      var shift = Math.sin(time * 1.4) * 260;
      var borderGrad = ctx.createLinearGradient(cardX + shift, cardY, cardX + cardW - shift, cardY + cardH);
      borderGrad.addColorStop(0, "#38f2ff");
      borderGrad.addColorStop(0.5, "#9b6bff");
      borderGrad.addColorStop(1, "#ffd36e");
      ctx.strokeStyle = borderGrad;
      ctx.lineWidth = 3;
      ctx.shadowColor = "#4ff2ff";
      ctx.shadowBlur = 16 * k;
      roundRectPath(ctx, cardX, cardY, cardW, cardH, 26);
      ctx.stroke();
      ctx.restore();
    }

    if (effectId === "club_flame_drop") {
      var fScrim = ctx.createRadialGradient(cx, cy, 40, cx, cy, cardW * 0.65);
      fScrim.addColorStop(0, "rgba(28, 6, 2, 0.68)");
      fScrim.addColorStop(1, "rgba(28, 6, 2, 0)");
      ctx.fillStyle = fScrim;
      ctx.fillRect(cx - cardW * 0.7, cy - cardH, cardW * 1.4, cardH * 2);

      for (var fi = 0; fi < 24; fi++) {
        var fLife = (time * (0.45 + hash(fi + 5) * 0.55) + hash(fi + 11)) % 1;
        var fpx = cx + (hash(fi + 23) - 0.5) * (rowMaxW + 200) + Math.sin(time * 5 + fi) * 18 * fLife;
        var fpy = cy + cardH * 0.48 - fLife * (cardH + 140);
        var fRad = (2.2 + hash(fi + 37) * 4.2) * (1 - fLife * 0.65);
        ctx.save();
        ctx.globalAlpha *= (1 - fLife) * 0.85 * k;
        ctx.fillStyle = fi % 3 === 0 ? "#fff2a6" : fi % 2 === 0 ? "#ff981a" : "#ff3314";
        ctx.beginPath();
        ctx.arc(fpx, fpy, fRad, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    if (effectId === "club_laser_glitch") {
      var laserCols = ["#00f0ff", "#a855f7", "#ff2a85"];
      for (var li = 0; li < 6; li++) {
        var originX = li < 3 ? 220 : 1700;
        var sweepAng = (li < 3 ? 0.55 : -0.55) + Math.sin(time * (1.2 + li * 0.25) + li) * 0.35 * k;
        var endX = originX + Math.sin(sweepAng) * 1250;
        var beamGrad = ctx.createLinearGradient(originX, 40, endX, 1040);
        beamGrad.addColorStop(0, laserCols[li % 3]);
        beamGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.save();
        ctx.globalAlpha *= 0.14 + 0.08 * beatWave;
        ctx.fillStyle = beamGrad;
        ctx.beginPath();
        ctx.moveTo(originX - 8, 40);
        ctx.lineTo(originX + 8, 40);
        ctx.lineTo(endX + 95, 1040);
        ctx.lineTo(endX - 95, 1040);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
      var lScrim = ctx.createLinearGradient(cardX, cy, cardX + cardW, cy);
      lScrim.addColorStop(0, "rgba(4, 8, 18, 0)");
      lScrim.addColorStop(0.15, "rgba(4, 8, 18, 0.65)");
      lScrim.addColorStop(0.85, "rgba(4, 8, 18, 0.65)");
      lScrim.addColorStop(1, "rgba(4, 8, 18, 0)");
      ctx.fillStyle = lScrim;
      ctx.fillRect(cardX - 60, cardY + 12, cardW + 120, cardH - 24);
    }

    if (effectId === "club_ktv_spark") {
      ctx.save();
      ctx.fillStyle = "rgba(6, 10, 22, 0.56)";
      roundRectPath(ctx, cardX, cardY + 8, cardW, cardH - 16, 28);
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 228, 77, 0.26)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    if (effectId === "club_cinema_epic") {
      ctx.save();
      var vig = ctx.createLinearGradient(cardX - 120, cy, cardX + cardW + 120, cy);
      vig.addColorStop(0, "rgba(6, 8, 14, 0)");
      vig.addColorStop(0.2, "rgba(6, 8, 14, 0.58)");
      vig.addColorStop(0.8, "rgba(6, 8, 14, 0.58)");
      vig.addColorStop(1, "rgba(6, 8, 14, 0)");
      ctx.fillStyle = vig;
      ctx.fillRect(cardX - 120, cardY, cardW + 240, cardH);

      // Soft anamorphic lens flare behind active line
      var flareX = cx + Math.sin(time * 0.75) * rowMaxW * 0.28;
      var flareGrad = ctx.createLinearGradient(flareX - 460, activeCenterY, flareX + 460, activeCenterY);
      flareGrad.addColorStop(0, "rgba(255, 224, 150, 0)");
      flareGrad.addColorStop(0.5, "rgba(255, 232, 168, 0.34)");
      flareGrad.addColorStop(1, "rgba(255, 224, 150, 0)");
      ctx.fillStyle = flareGrad;
      ctx.fillRect(flareX - 460, activeCenterY - 4, 920, 8);

      // Top & bottom tapered golden rules
      var ruleW = Math.min(1440, rowMaxW + 220);
      var ruleGrad = ctx.createLinearGradient(cx - ruleW / 2, 0, cx + ruleW / 2, 0);
      ruleGrad.addColorStop(0, "rgba(232, 196, 116, 0)");
      ruleGrad.addColorStop(0.25, "rgba(232, 196, 116, 0.75)");
      ruleGrad.addColorStop(0.5, "rgba(255, 243, 207, 0.95)");
      ruleGrad.addColorStop(0.75, "rgba(232, 196, 116, 0.75)");
      ruleGrad.addColorStop(1, "rgba(232, 196, 116, 0)");
      ctx.fillStyle = ruleGrad;
      ctx.fillRect(cx - ruleW / 2, activeCenterY - activeBlockH / 2 - 22, ruleW, 2);
      ctx.fillRect(cx - ruleW / 2, activeCenterY + activeBlockH / 2 + 20, ruleW, 2);
      ctx.restore();
    }

    // Draw each active lyric row with per-template choreography
    ctx.font = fontSpec(fitted);
    var beforeCount = 0;
    var lastSparkX = cx;
    var lastSparkY = activeCenterY;

    for (var rowIdx = 0; rowIdx < rows.length; rowIdx++) {
      var rowText = rows[rowIdx];
      var ty = activeCenterY + (rowIdx - (rows.length - 1) / 2) * lineGap;
      var rw = rowWidths[rowIdx];
      var rowLeft = cx - rw / 2;

      if (effectId === "club_cinema_epic") {
        // Wide-tracked character rendering
        var cGlyphs = Array.from(rowText);
        var track = fitted * 0.16;
        var curX = rowLeft;
        for (var cgi = 0; cgi < cGlyphs.length; cgi++) {
          var ch = cGlyphs[cgi];
          var cw = ctx.measureText(ch).width;
          var cgp = glyphProgress(line, time, style.sweepMode, beforeCount + cgi);
          ctx.save();
          ctx.lineWidth = Math.max(2, outlineW * 0.75);
          ctx.strokeStyle = "rgba(8, 10, 16, 0.9)";
          ctx.strokeText(ch, curX, ty);
          ctx.fillStyle = baseColor;
          ctx.fillText(ch, curX, ty);
          if (cgp > 0 && style.sweep) {
            ctx.beginPath();
            ctx.rect(curX - 4, ty - fitted * 0.7, (cw + 8) * cgp, fitted * 1.4);
            ctx.clip();
            ctx.shadowColor = "rgba(255, 224, 150, 0.7)";
            ctx.shadowBlur = 14 * k;
            ctx.fillStyle = makeSweepFill(curX, ty - fitted * 0.5, curX, ty + fitted * 0.5, [[0, "#fff8e1"], [0.5, fillColor], [1, "#c89a42"]]);
            ctx.fillText(ch, curX, ty);
          }
          ctx.restore();
          curX += cw + track;
        }
        boxes.push({ x: rowLeft, y: ty - fitted / 2, width: rw, height: fitted, text: rowText });
        beforeCount += cGlyphs.length;
        continue;
      }

      var seg = buildClubRowSegments(ctx, rowText, beforeCount, line, time, style.sweepMode, cx);
      if (seg.activeUnit || rowIdx === 0) {
        lastSparkX = seg.sweepX;
        lastSparkY = ty;
      }

      // 1. Jianying dynamic neon pill behind active word
      if (effectId === "club_jianying_impact" && seg.activeUnit) {
        var au = seg.activeUnit;
        var padX = 14;
        var padY = fitted * 0.18;
        ctx.save();
        ctx.fillStyle = "#ff3b6b";
        roundRectPath(ctx, au.x - padX + 5, ty - fitted * 0.52 - padY + 5, au.width + padX * 2, fitted * 1.04 + padY * 2, 14);
        ctx.fill();
        ctx.fillStyle = fillColor;
        roundRectPath(ctx, au.x - padX, ty - fitted * 0.52 - padY, au.width + padX * 2, fitted * 1.04 + padY * 2, 14);
        ctx.fill();
        ctx.restore();
      }

      // 2. 3D Gold Extrusion depth layers
      if (effectId === "club_gold_3d") {
        ctx.save();
        for (var d = 8; d >= 1; d--) {
          ctx.fillStyle = d > 5 ? "#1b0e02" : d > 2 ? "#4b2c06" : "#78490b";
          ctx.fillText(rowText, rowLeft + d * 1.5, ty + d * 1.9);
        }
        ctx.restore();
      }

      // 3. Laser Glitch RGB split ghost layers
      if (effectId === "club_laser_glitch") {
        var activePop = seg.activeUnit ? seg.activeUnit.pop : 0;
        var splitPx = (2.5 + (attack * 14 + activePop * 7)) * k;
        ctx.save();
        ctx.globalAlpha *= 0.65;
        ctx.fillStyle = "#ff2566";
        ctx.fillText(rowText, rowLeft - splitPx, ty - 1);
        ctx.fillStyle = "#00f0ff";
        ctx.fillText(rowText, rowLeft + splitPx, ty + 1);
        ctx.restore();
      }

      // 4. Cyber Spectrum dual neon outer chromatic glow
      if (effectId === "club_cyber_spectrum") {
        ctx.save();
        ctx.globalAlpha *= 0.6;
        ctx.shadowColor = "#00f5ff";
        ctx.shadowBlur = 18 * k;
        ctx.fillStyle = "#00f5ff";
        ctx.fillText(rowText, rowLeft - 2, ty);
        ctx.shadowColor = "#ff2bd6";
        ctx.fillStyle = "#ff2bd6";
        ctx.fillText(rowText, rowLeft + 2, ty);
        ctx.restore();
      }

      // 5. Render units (supports per-word / per-chunk pop & exact sweep)
      for (var ui = 0; ui < seg.units.length; ui++) {
        var unit = seg.units[ui];
        var ux = unit.x;
        var uw = unit.width;
        var uCenter = ux + uw / 2;
        var popScale = 1;
        if (effectId === "club_cyber_spectrum" || effectId === "club_jianying_impact" || effectId === "club_flame_drop") {
          popScale = 1 + unit.pop * (effectId === "club_jianying_impact" ? 0.15 : 0.12) * k;
        } else if (unit.active) {
          popScale = 1 + 0.05 * k;
        }

        ctx.save();
        if (popScale !== 1) {
          ctx.translate(uCenter, ty);
          ctx.scale(popScale, popScale);
          ctx.translate(-uCenter, -ty);
        }

        // Base outline & shadow
        ctx.lineWidth = effectId === "club_jianying_impact" ? Math.max(6, outlineW * 1.4) : Math.max(3, outlineW);
        ctx.strokeStyle = effectId === "club_gold_3d" ? "#1c0e02" : effectId === "club_flame_drop" ? "#1a0602" : outlineColor;
        if (style.shadow) {
          ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
          ctx.shadowBlur = 6;
          ctx.shadowOffsetY = 3;
        }

        if (effectId === "club_hk_neon") {
          var neonCol = ui % 2 === 0 ? "#ff2e93" : "#24f0ff";
          ctx.shadowColor = neonCol;
          ctx.shadowBlur = (unit.p > 0 ? 24 : 10) * k;
        }

        if (ctx.lineWidth > 0 && !(effectId === "club_jianying_impact" && unit === seg.activeUnit)) ctx.strokeText(unit.text, ux, ty);

        // Unsung base fill
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        if (effectId === "club_jianying_impact" && unit === seg.activeUnit) {
          ctx.fillStyle = "#0a0d16";
          ctx.fillText(unit.text, ux, ty);
        } else {
          ctx.fillStyle = baseColor;
          ctx.fillText(unit.text, ux, ty);
        }

        // Progressive sweep fill
        if (unit.p > 0 && style.sweep && !(effectId === "club_jianying_impact" && unit === seg.activeUnit)) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(ux - 4, ty - fitted * 0.72, (uw + 8) * unit.p, fitted * 1.44);
          ctx.clip();

          if (effectId === "club_cyber_spectrum") {
            ctx.fillStyle = makeSweepFill(rowLeft, ty, rowLeft + rw, ty, [[0, "#00f5ff"], [0.5, "#a78bfa"], [1, "#ff2bd6"]]);
          } else if (effectId === "club_gold_3d") {
            ctx.fillStyle = makeSweepFill(ux, ty - fitted * 0.5, ux, ty + fitted * 0.5, [[0, "#fff8d6"], [0.35, "#f9cf58"], [0.7, "#c68416"], [1, "#ffe894"]]);
          } else if (effectId === "club_hk_neon") {
            ctx.shadowColor = ui % 2 === 0 ? "#ff2e93" : "#24f0ff";
            ctx.shadowBlur = 20 * k;
            ctx.fillStyle = "#fff5fb";
          } else if (effectId === "club_aurora_glass") {
            ctx.shadowColor = "#4ff2ff";
            ctx.shadowBlur = 16 * k;
            ctx.fillStyle = makeSweepFill(rowLeft, ty, rowLeft + rw, ty, [[0, "#4ff2ff"], [0.5, "#b788ff"], [1, "#ffe084"]]);
          } else if (effectId === "club_flame_drop") {
            ctx.shadowColor = "#ff5a1f";
            ctx.shadowBlur = 18 * k;
            ctx.fillStyle = makeSweepFill(ux, ty - fitted * 0.45, ux, ty + fitted * 0.45, [[0, "#fff7d6"], [0.45, "#ffb020"], [1, "#ff3314"]]);
          } else if (effectId === "club_laser_glitch") {
            ctx.fillStyle = makeSweepFill(rowLeft, ty, rowLeft + rw, ty, [[0, "#38f3ff"], [0.55, "#ffffff"], [1, "#ff2a85"]]);
          } else if (effectId === "club_ktv_spark") {
            ctx.fillStyle = makeSweepFill(rowLeft, ty, rowLeft + rw, ty, [[0, "#ffe44d"], [0.5, "#ff70c8"], [1, "#3df5ff"]]);
          } else {
            ctx.fillStyle = makeSweepFill(rowLeft, ty, rowLeft + rw, ty, null);
          }

          ctx.fillText(unit.text, ux, ty);

          // 3D Gold diagonal shimmer sheen pass
          if (effectId === "club_gold_3d") {
            var shimmerCycle = (age * 0.85) % 2.2;
            if (shimmerCycle < 1) {
              var sx = rowLeft - 80 + (rw + 160) * shimmerCycle;
              var sGrad = ctx.createLinearGradient(sx - 50, ty - fitted * 0.5, sx + 50, ty + fitted * 0.5);
              sGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
              sGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.72)");
              sGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
              ctx.fillStyle = sGrad;
              ctx.fillText(unit.text, ux, ty);
            }
          }
          ctx.restore();
        }
        ctx.restore();
      }

      // Laser Glitch subtle scanline sheen over active row
      if (effectId === "club_laser_glitch") {
        ctx.save();
        ctx.globalAlpha *= 0.2 * k;
        ctx.fillStyle = "#00f0ff";
        for (var sy = ty - fitted * 0.45; sy < ty + fitted * 0.45; sy += 8) {
          ctx.fillRect(rowLeft - 10, sy, rw + 20, 2);
        }
        ctx.restore();
      }

      boxes.push({ x: rowLeft, y: ty - fitted / 2, width: rw, height: fitted, text: rowText });
      beforeCount += Array.from(rowText).length;
    }

    // KTV Spark live sparkling stars right at the sweep frontier
    if (effectId === "club_ktv_spark" && lineP > 0.01 && lineP < 0.995) {
      for (var spi = 0; spi < 10; spi++) {
        var spLife = (time * 2.4 + spi * 0.1) % 1;
        var spAng = spi * 0.95 + time * 2;
        var spDist = spLife * (28 + hash(spi + 7) * 34) * k;
        var spX = lastSparkX + Math.cos(spAng) * spDist * 0.8;
        var spY = lastSparkY + Math.sin(spAng) * spDist * 0.9 - spLife * 14;
        var spRad = (5 + hash(spi + 19) * 8) * (1 - spLife * 0.65);
        drawSparkStar(ctx, spX, spY, spRad, spi % 2 === 0 ? "#fff5b8" : "#5ceeff", (1 - spLife) * 0.95);
      }
    }

    // Draw upcoming next line (crisp depth-faded dual-line hierarchy)
    if (nextLine) {
      var nextY = activeCenterY + activeBlockH / 2 + nextSize / 2 + 28;
      ctx.save();
      ctx.font = fontSpec(nextSize);
      var nextMaxW = 1480;
      var nextMeasured = ctx.measureText(nextLine.text).width;
      var nextFit = Math.min(nextSize, nextSize * nextMaxW / Math.max(1, nextMeasured));
      ctx.font = fontSpec(nextFit);
      ctx.textAlign = "center";
      ctx.globalAlpha *= effectId === "club_ktv_spark" ? 0.78 : 0.58;
      ctx.lineWidth = Math.max(2, outlineW * 0.65);
      ctx.strokeStyle = "rgba(6, 9, 16, 0.88)";
      ctx.strokeText(nextLine.text, cx, nextY);
      ctx.fillStyle = effectId === "club_gold_3d" || effectId === "club_cinema_epic" ? "#efe2be" : "#dbe7ff";
      ctx.fillText(nextLine.text, cx, nextY);
      ctx.restore();
      var nw = Math.min(nextMaxW, nextMeasured);
      boxes.push({ x: cx - nw / 2, y: nextY - nextFit / 2, width: nw, height: nextFit, text: nextLine.text });
    }

    ctx.restore();
    return boxes;
  }
  function paint(canvas, lines, input, time, settings, displayWindows) {
    var effectId = settings && settings.effect;
    var preset = presets.find(function(p) { return p.id === effectId; });
    if (preset && effectId && effectId.indexOf("club_") === 0) {
      return paintClub(canvas, lines, input, time, settings, preset, displayWindows);
    }
    const boxes = paintPrimary(canvas, lines, input, time, settings, displayWindows);
    const style = styleCore.apply({ ...input, ...defaults(settings.effect) }, settings);
    const primary = phrase(lines, style, time, displayWindows);
    if (!primary) return boxes;
    const secondary = (displayWindows || timing.get(lines).windows).find((w) => w.line !== primary.line && time >= w.start && time < w.end);
    if (!secondary) return boxes;
    const ctx = canvas.getContext("2d"), line = secondary.line;
    ctx.save();
    ctx.font = `700 48px "${style.font}"`;
    const size = Math.min(48, 48 * 1680 / Math.max(1, ctx.measureText(line.text).width));
    ctx.font = `700 ${size}px "${style.font}"`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const width = ctx.measureText(line.text).width, x = (1920 - width) / 2;
    const y = style.position && boxes.length ? Math.max(...boxes.map((box) => box.y + box.height)) + 80 - size / 2 : 1e3;
    karaoke.applyMotion(ctx, karaoke.animationFrame(secondary, style, time), x, y);
    ctx.lineJoin = "round";
    ctx.lineWidth = style.outlineWidth * 2;
    ctx.strokeStyle = style.outline;
    ctx.fillStyle = style.base;
    if (style.outlineWidth) ctx.strokeText(line.text, x, y);
    ctx.fillText(line.text, x, y);
    if (style.sweep) for (const span of sweepSpans(ctx, line, time, style.sweepMode, line.text)) {
      ctx.save();
      paintSpan(ctx, span, x, y - size, y + size, style.fill, style.base, () => ctx.fillText(line.text, x, y));
      ctx.restore();
    }
    ctx.restore();
    canvas.setAttribute("aria-label", primary.line.text + " / " + line.text);
    return [...boxes, { x, y: y - size / 2, width, height: size, text: line.text }];
  }
  let fxTextLayer = null;
  function fxEnsureTextLayer() {
    if (!fxTextLayer) { fxTextLayer = document.createElement("canvas"); fxTextLayer.width = 1920; fxTextLayer.height = 1080; }
    return fxTextLayer;
  }
  function fxRowBoxes(ctx, rows, x, y, fitted) {
    return rows.map((row, ri) => {
      const ty = y + (ri - (rows.length - 1) / 2) * fitted * 1.15;
      const rw = ctx.measureText(row).width;
      return { x: x - rw / 2, y: ty - fitted / 2, width: rw, height: fitted, text: row };
    });
  }
  function fxDrawGoldText(ctx, rows, font, fitted, x, y, halfHeight, base, fill, outline, outlineWidth, age, k, revealAll, revealTiming) {
    const grad = ctx.createLinearGradient(0, y - halfHeight, 0, y + halfHeight);
    grad.addColorStop(0, base); grad.addColorStop(0.52, "#ffe8ae"); grad.addColorStop(1, fill);
    const totalChars = rows.reduce((n, row) => n + [...row].length, 0);
    const delay0 = revealTiming && Number.isFinite(revealTiming.delay) ? revealTiming.delay : 0.04;
    const span = revealTiming && Number.isFinite(revealTiming.span) ? revealTiming.span : 0.38;
    const stagger = revealTiming && Number.isFinite(revealTiming.stagger) ? revealTiming.stagger : Math.min(0.022, Math.max(0.008, span / Math.max(1, totalChars)));
    let order = 0;
    rows.forEach((row, ri) => {
      const ty0 = y + (ri - (rows.length - 1) / 2) * fitted * 1.15;
      const chars = [...row];
      let totalW = 0; const widths = chars.map((ch) => ctx.measureText(ch).width); widths.forEach((w) => totalW += w);
      let cx0 = x - totalW / 2;
      chars.forEach((ch, ci) => {
        const cw = widths[ci];
        const charDelay = delay0 + order * stagger;
        const rv = revealAll ? 1 : Math.max(0, Math.min(1, (age - charDelay) / span));
        const re = 1 - (1 - rv) ** 3;
        if (rv > 0) {
          const und = Math.sin(age * 3.1 + (ri * 5 + ci) * 0.62) * 4.5 * k * re;
          ctx.save();
          ctx.translate(cx0 + cw / 2, ty0 + und + (1 - re) * 42 * k);
          ctx.rotate((1 - re) * (hash(ri * 13 + ci * 7) * 1.6 - 0.8));
          ctx.scale(0.26 + 0.74 * re, 0.26 + 0.74 * re);
          ctx.globalAlpha *= re;
          ctx.shadowColor = "rgba(255,210,110," + (0.45 + 0.35 * (1 - re)) + ")"; ctx.shadowBlur = (14 + 12 * (1 - re)) * k;
          if (outlineWidth) { ctx.strokeStyle = outline || "#3a1a08"; ctx.lineWidth = outlineWidth * 2.2; ctx.strokeText(ch, -cw / 2, 0); }
          ctx.fillStyle = grad; ctx.fillText(ch, -cw / 2, 0);
          ctx.restore();
        } else if (!revealAll && age > charDelay - 0.14) {
          // 字块落位前的一缕金光粒子，贴近文字路径汇入
          const lead = Math.max(0, Math.min(1, 1 - (charDelay - age) / 0.14));
          ctx.save();
          ctx.globalAlpha *= 0.55 * lead;
          ctx.fillStyle = "#ffe9a8";
          ctx.shadowColor = fill; ctx.shadowBlur = 10 * k;
          ctx.beginPath();
          ctx.arc(cx0 + cw / 2 + (hash(order + 3) - 0.5) * 30 * (1 - lead), ty0 - 26 * (1 - lead), 2.2 + 1.8 * lead, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        cx0 += cw; order++;
      });
    });
  }
  function fxDragonHead(ctx, hp, prev, base, fill, k, age) {
    const angle = Math.atan2(hp.y - prev.y, hp.x - prev.x);
    const hs = Math.max(62, Math.min(88, 72 + 8 * Math.sin(age * 2)));
    ctx.save();
    ctx.translate(hp.x, hp.y);
    ctx.rotate(angle);
    ctx.shadowColor = "rgba(233,199,127,0.65)"; ctx.shadowBlur = 16 * k;
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    // skull + snout
    ctx.fillStyle = fill; ctx.strokeStyle = "#3a1a08"; ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-hs * 0.7, -hs * 0.42);
    ctx.quadraticCurveTo(hs * 0.28, -hs * 0.86, hs * 1.22, -hs * 0.24);
    ctx.quadraticCurveTo(hs * 1.52, 0, hs * 1.22, hs * 0.26);
    ctx.quadraticCurveTo(hs * 0.32, hs * 0.78, -hs * 0.7, hs * 0.48);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    // open mouth / tongue
    ctx.fillStyle = "#a8231b";
    ctx.beginPath(); ctx.moveTo(hs * 0.18, hs * 0.2); ctx.lineTo(hs * 1.34, hs * 0.16); ctx.lineTo(hs * 0.46, hs * 0.44); ctx.closePath(); ctx.fill();
    // teeth
    ctx.fillStyle = "#fff8e2";
    for (let t = 0; t < 3; t++) {
      const tx = hs * (0.52 + t * 0.24);
      ctx.beginPath(); ctx.moveTo(tx, hs * 0.19); ctx.lineTo(tx + hs * 0.09, hs * 0.19); ctx.lineTo(tx + hs * 0.045, hs * 0.37); ctx.closePath(); ctx.fill();
    }
    // eye
    ctx.fillStyle = "#240c06"; ctx.beginPath(); ctx.arc(hs * 0.54, -hs * 0.22, hs * 0.14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#fffbe6"; ctx.beginPath(); ctx.arc(hs * 0.57, -hs * 0.24, hs * 0.06, 0, Math.PI * 2); ctx.fill();
    // antler horns
    ctx.strokeStyle = "#f7dc9b"; ctx.lineWidth = Math.max(3, hs * 0.12);
    ctx.beginPath(); ctx.moveTo(-hs * 0.12, -hs * 0.46); ctx.quadraticCurveTo(-hs * 0.36, -hs * 0.94, -hs * 0.04, -hs * 1.25); ctx.moveTo(-hs * 0.05, -hs * 0.95); ctx.lineTo(hs * 0.2, -hs * 1.06); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(hs * 0.14, -hs * 0.52); ctx.quadraticCurveTo(hs * 0.04, -hs * 0.94, hs * 0.3, -hs * 1.16); ctx.moveTo(hs * 0.12, -hs * 0.85); ctx.lineTo(-hs * 0.08, -hs * 0.96); ctx.stroke();
    // whiskers
    ctx.strokeStyle = base; ctx.lineWidth = Math.max(2, hs * 0.07);
    ctx.beginPath(); ctx.moveTo(hs * 1.1, -hs * 0.08); ctx.bezierCurveTo(hs * 1.68, -hs * 0.42, hs * 1.8, hs * 0.18, hs * 2.24, 0); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(hs * 1.1, hs * 0.12); ctx.bezierCurveTo(hs * 1.62, hs * 0.34, hs * 1.7, hs * 0.68, hs * 2.08, hs * 0.56); ctx.stroke();
    // mane
    ctx.fillStyle = "#d94b36";
    for (let m = 0; m < 4; m++) {
      const my = -hs * 0.46 + m * hs * 0.28;
      ctx.beginPath(); ctx.moveTo(-hs * 0.5, my); ctx.lineTo(-hs * 1.08, my - hs * 0.2); ctx.lineTo(-hs * 0.58, my + hs * 0.18); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }
  function paintFxDragonColumn(ctx, o) {
    const rows = o.rows, font = o.font, fitted = o.fitted, x = o.x, y = o.y, width = o.width, halfHeight = o.halfHeight;
    const style = o.style, base = o.base, fill = o.fill, age = o.age, k = o.intensity * 0.6 + 0.4;
    const hit = Math.max(0.08, Math.min(1.2, Number(style.hitMs) / 1000 || 0.38));
    const win = Math.max(0.08, Math.min(1.2, Number(style.windowMs) / 1000 || 0.35));
    const dur = Math.max(0.46, Math.min(0.85, win * 1.9));
    const enterT = Math.min(1, age / dur), enterEase = 1 - (1 - enterT) ** 3;
    ctx.font = `700 ${fitted}px "${font}"`;
    const boxes = fxRowBoxes(ctx, rows, x, y, fitted);
    const ax = width / 2 + fitted * 0.32, ry = Math.max(150, halfHeight + fitted * 0.62);
    // 气旋光带：绕文字上下盘旋，分为文字后/文字前两层，增强“龙卷柱”空间感
    function drawSwirl(front) {
      ctx.save();
      ctx.lineCap = "round";
      for (let s = 0; s < 3; s++) {
        const N2 = 46, pts2 = [];
        for (let i = 0; i <= N2; i++) {
          const u = i / N2;
          const phase = u * Math.PI * 2 * 1.35 + age * (2.1 + hit * 1.4) * k + s * 2.1;
          const py = y + Math.sin(phase) * ry * (0.46 + s * 0.08) * (0.7 + 0.3 * enterEase);
          pts2.push({ x: x - width / 2 - fitted * 0.5 + u * (width + fitted), y: py, d: Math.cos(phase) });
        }
        for (let i = 0; i < N2; i++) {
          const p0 = pts2[i], p1 = pts2[i + 1], mid = (p0.d + p1.d) / 2;
          if ((mid >= 0) !== front) continue;
          ctx.globalAlpha = (front ? 0.3 : 0.18) * (0.4 + 0.6 * enterEase) * (0.65 + 0.35 * Math.sin(Math.PI * i / N2));
          ctx.strokeStyle = s === 1 ? base : fill;
          ctx.lineWidth = (front ? 4.6 : 3.2) - s * 0.7;
          ctx.shadowColor = fill; ctx.shadowBlur = front ? 12 * k : 6 * k;
          ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
          if (i % 7 === 3) {
            ctx.globalAlpha *= 0.9; ctx.fillStyle = "#fff1c4";
            ctx.beginPath(); ctx.arc(p1.x, p1.y, 2.2 + 1.5 * hash(i + s * 11), 0, Math.PI * 2); ctx.fill();
          }
        }
      }
      ctx.restore();
    }
    // 龙身沿文字水平轴螺旋盘绕：左尾右头，前后穿插文字（cos(theta)>0 在文字前，<0 在文字后）
    const turns = 2.35, N = 184, pts = [];
    const phaseOff = age * (1.55 + 0.7 * hit) * k;
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const theta = u * Math.PI * 2 * turns - phaseOff;
      const px = x - ax + u * ax * 2 + Math.sin(theta * 0.5 + age * 1.2) * 9 * k;
      const py = y + Math.sin(theta) * ry * (0.94 + 0.08 * Math.cos(theta * 2));
      const depth = Math.cos(theta);
      pts.push({ x: px, y: py, depth, u, theta });
    }
    function drawPass(front) {
      ctx.save();
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      for (let i = 0; i < N; i++) {
        const p0 = pts[i], p1 = pts[i + 1], mid = (p0.depth + p1.depth) / 2;
        if ((mid >= 0) !== front) continue;
        const u = (i + 0.5) / N;
        const w = 7 + 29 * Math.sin(Math.pow(u, 0.78) * Math.PI) + (u > 0.82 ? (u - 0.82) * 92 : 0);
        ctx.strokeStyle = "rgba(38,16,6,0.96)"; ctx.lineWidth = w + 9;
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
        ctx.strokeStyle = fill; ctx.lineWidth = w;
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
        ctx.save(); ctx.globalAlpha *= 0.78; ctx.strokeStyle = base; ctx.lineWidth = Math.max(1.5, w * 0.3);
        ctx.beginPath(); ctx.moveTo(p0.x, p0.y - w * 0.14); ctx.lineTo(p1.x, p1.y - w * 0.14); ctx.stroke(); ctx.restore();
        if (i % 4 === 1) {
          const dxs = p1.x - p0.x, dys = p1.y - p0.y;
          ctx.save(); ctx.globalAlpha *= 0.55; ctx.fillStyle = "#b8741f";
          ctx.beginPath(); ctx.ellipse(p0.x, p0.y, w * 0.42, w * 0.24, Math.atan2(dys, dxs), 0, Math.PI * 2); ctx.fill(); ctx.restore();
        }
        if (i % 5 === 0) {
          const dx = p1.x - p0.x, dy = p1.y - p0.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len;
          const side = mid >= 0 ? 1 : -1, bx = (p0.x + p1.x) / 2, by = (p0.y + p1.y) / 2;
          ctx.fillStyle = "#d13f2b";
          ctx.beginPath(); ctx.moveTo(bx + nx * side * w * 0.3, by + ny * side * w * 0.3);
          ctx.lineTo(bx + nx * side * (w * 0.3 + 22), by + ny * side * (w * 0.3 + 22) + 6);
          ctx.lineTo(bx + dx / len * 14 + nx * side * w * 0.3, by + dy / len * 14 + ny * side * w * 0.3);
          ctx.closePath(); ctx.fill();
        }
      }
      // tail fan
      const tp = pts[0], np = pts[5];
      if ((tp.depth >= 0) === front) {
        const ang = Math.atan2(np.y - tp.y, np.x - tp.x);
        ctx.save(); ctx.translate(tp.x, tp.y); ctx.rotate(ang);
        ctx.fillStyle = fill; ctx.strokeStyle = "#3a1a08"; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(58, -30); ctx.lineTo(40, 0); ctx.lineTo(58, 30); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.restore();
      }
      const hp = pts[N], prev = pts[N - 7];
      if ((hp.depth >= 0) === front) fxDragonHead(ctx, hp, prev, base, fill, k, age);
      ctx.restore();
    }
    // 入场冲击环与上升金尘
    if (age < dur) {
      ctx.save();
      ctx.globalAlpha *= (1 - enterT) * 0.55 * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(x, y, width * 0.18 + enterEase * width * 0.62, halfHeight * 0.32 + enterEase * halfHeight * 1.05, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    ctx.save();
    for (let i = 0; i < 16; i++) {
      const rise = (age * (0.22 + hash(i + 3) * 0.35) + hash(i + 7)) % 1;
      const px = x - width / 2 - 40 + hash(i) * (width + 80) + Math.sin(age * 2.4 + i) * 20;
      const py = y + halfHeight + 90 - rise * (halfHeight * 2 + 180);
      ctx.globalAlpha = 0.42 * (1 - rise) * enterEase;
      ctx.fillStyle = i % 2 ? "#ffe7a6" : fill;
      ctx.beginPath(); ctx.arc(px, py, 1.8 + hash(i + 5) * 2.6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    drawSwirl(false);
    drawPass(false);
    drawSwirl(true);
    fxDrawGoldText(ctx, rows, font, fitted, x, y, halfHeight, base, fill, style.outline, style.outlineWidth, age, k, false, {
      delay: 0.04,
      span: Math.max(0.22, Math.min(0.5, dur * 0.62)),
      stagger: Math.min(0.022, Math.max(0.007, (Math.max(0.22, Math.min(0.5, dur * 0.62))) / Math.max(1, rows.reduce((n, row) => n + [...row].length, 0) + 2)))
    });
    drawPass(true);
    return boxes;
  }
  function paintFxInkBurst(ctx, o) {
    const rows = o.rows, font = o.font, fitted = o.fitted, x = o.x, y = o.y, width = o.width, halfHeight = o.halfHeight;
    const style = o.style, base = o.base, fill = o.fill, age = o.age, k = o.intensity * 0.6 + 0.4;
    ctx.font = `700 ${fitted}px "${font}"`;
    const boxes = fxRowBoxes(ctx, rows, x, y, fitted);
    const layer = fxEnsureTextLayer(), tc = layer.getContext("2d");
    tc.setTransform(1, 0, 0, 1, 0, 0); tc.clearRect(0, 0, 1920, 1080);
    tc.save(); tc.textAlign = "center"; tc.textBaseline = "middle"; tc.lineJoin = "round"; tc.font = `700 ${fitted}px "${font}"`;
    const grad = tc.createLinearGradient(0, y - halfHeight, 0, y + halfHeight);
    grad.addColorStop(0, base); grad.addColorStop(0.58, base); grad.addColorStop(1, fill);
    rows.forEach((row, ri) => {
      const ty = y + (ri - (rows.length - 1) / 2) * fitted * 1.15;
      if (style.outlineWidth) { tc.strokeStyle = "#12080b"; tc.lineWidth = style.outlineWidth * 2.2; tc.strokeText(row, x, ty); }
      tc.fillStyle = grad; tc.fillText(row, x, ty);
    });
    tc.restore();
    const hit = Math.max(0.08, Math.min(1.2, Number(style.hitMs) / 1000 || 0.38));
    const win = Math.max(0.08, Math.min(1.2, Number(style.windowMs) / 1000 || 0.35));
    const dropDur = Math.max(0.14, Math.min(0.32, hit * 0.55));
    const revealDur = Math.max(0.36, Math.min(0.75, win * 1.05));
    const dropT = Math.min(1, age / dropDur);
    const revealT = Math.max(0, Math.min(1, (age - dropDur) / revealDur));
    const eRev = 1 - (1 - revealT) ** 2.4;
    const ix = x + Math.sin(age * 2.3) * 8 * k, iy = y - halfHeight * 0.12;
    if (dropT < 1) {
      const dy = -120 + (iy + 120) * (dropT ** 2), dx = ix + Math.sin(dropT * 5.5) * 16 * k;
      // 主墨滴拖尾 + 周围细碎墨珠跟随下落
      ctx.save(); ctx.globalAlpha *= 0.35; ctx.strokeStyle = fill; ctx.lineWidth = 5 + 7 * (1 - dropT); ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(dx, dy - 90 * (0.4 + dropT)); ctx.quadraticCurveTo(dx - 10, dy - 50, dx, dy + 6); ctx.stroke(); ctx.restore();
      for (let i = 0; i < 7; i++) {
        const lag = Math.max(0.2, dropT - 0.04 - i * 0.025);
        const sdy = -120 + (iy + 120) * (lag ** 2);
        const sdx = dx + (hash(i + 21) - 0.5) * (36 + 44 * lag) + Math.sin(lag * 6 + i) * 10 * k;
        ctx.save();
        ctx.globalAlpha *= 0.5 * lag;
        ctx.fillStyle = i % 3 ? fill : "#140b0f";
        ctx.beginPath(); ctx.ellipse(sdx, sdy + 20 + i * 8, 3 + hash(i + 2) * 4, 5 + hash(i + 4) * 6, 0.3, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      ctx.save(); ctx.shadowColor = fill; ctx.shadowBlur = 22 * k;
      const ds = 36 + 20 * dropT;
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.moveTo(dx, dy - ds * 1.6);
      ctx.bezierCurveTo(dx + ds * 0.85, dy - ds * 0.25, dx + ds, dy + ds * 0.45, dx, dy + ds * 0.85);
      ctx.bezierCurveTo(dx - ds, dy + ds * 0.45, dx - ds * 0.85, dy - ds * 0.25, dx, dy - ds * 1.6);
      ctx.fill();
      ctx.fillStyle = "rgba(20,12,16,.92)";
      ctx.beginPath(); ctx.ellipse(dx, dy + ds * 0.12, ds * 0.62, ds * 0.86, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.75)";
      ctx.beginPath(); ctx.ellipse(dx - ds * 0.22, dy - ds * 0.05, ds * 0.15, ds * 0.28, -0.4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return boxes;
    }
    const impactAge = age - dropDur;
    const sp = Math.min(1, impactAge / Math.max(0.26, win * 0.8)), spEase = 1 - (1 - sp) ** 3;
    ctx.save();
    // 落点冲击波：一圈快速扩散的水墨环
    ctx.globalAlpha *= 0.45 * (1 - sp) * k;
    ctx.strokeStyle = fill; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.ellipse(ix, iy, 30 + spEase * Math.max(width, halfHeight * 2) * 0.7, 14 + spEase * halfHeight * 1.1, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    ctx.save();
    for (let i = 0; i < 28; i++) {
      const th = hash(i) * Math.PI * 2, spd = 90 + hash(i + 4) * 420, dist = spEase * spd * k;
      const px = ix + Math.cos(th) * dist * 1.5, py = iy + Math.sin(th) * dist * 0.55 + spEase * spEase * 90 * k;
      const r = (4 + hash(i + 9) * 15) * (1 - sp * 0.6) * k;
      if (r <= 0.5) continue;
      ctx.globalAlpha *= 0.76 * (1 - sp * 0.72); ctx.fillStyle = i % 3 ? "#170b0f" : fill;
      if (i % 5 === 0) { ctx.beginPath(); ctx.arc(px, py, r * 0.78, 0, Math.PI * 2); }
      else { ctx.beginPath(); ctx.ellipse(px, py, r * 1.3, r * 0.8, th, 0, Math.PI * 2); }
      ctx.fill();
    }
    ctx.restore();
    const washR = 40 + eRev * Math.max(width, halfHeight * 2) * 0.72;
    ctx.save(); ctx.globalAlpha *= 0.24 * (1 - revealT * 0.45) * k;
    const wg = ctx.createRadialGradient(ix, iy, 0, ix, iy, washR);
    wg.addColorStop(0, fill); wg.addColorStop(0.55, "rgba(80,20,28,.5)"); wg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = wg; ctx.beginPath(); ctx.ellipse(ix, iy, washR * 1.45, washR * 0.6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    if (revealT <= 0) return boxes;
    if (eRev >= 0.995) {
      ctx.save(); ctx.drawImage(layer, 0, 0); ctx.restore();
      // 墨迹落定后的余韵：两侧淡墨飞白与持续微颤墨晕
      ctx.save();
      ctx.globalAlpha *= 0.22 * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 3; ctx.lineCap = "round";
      for (let s = 0; s < 4; s++) {
        const side = s % 2 ? 1 : -1, yy = y - halfHeight * 0.6 + (s >> 1) * halfHeight * 0.9 + Math.sin(age * 2.1 + s) * 3 * k;
        const sx0 = x + side * (width / 2 + fitted * 0.12), sx1 = sx0 + side * (30 + hash(s + 3) * 34) * k;
        ctx.beginPath(); ctx.moveTo(sx0, yy); ctx.quadraticCurveTo((sx0 + sx1) / 2, yy - 8 * k, sx1, yy + Math.sin(age * 2.7 + s) * 5 * k); ctx.stroke();
      }
      ctx.restore();
      return boxes;
    }
    ctx.save();
    const R = eRev * (width * 0.64 + fitted * 0.68);
    ctx.beginPath();
    for (let s = 0; s < 34; s++) {
      const ox = -width / 2 - fitted * 0.15 + (width + fitted * 0.3) * (s / 33);
      const dxo = ox - (ix - x);
      if (Math.abs(dxo) > R) continue;
      const edge = Math.sqrt(Math.max(0, 1 - (dxo / Math.max(1, R)) ** 2));
      const wob = 0.86 + 0.28 * Math.sin(s * 2.3 + age * 4) + 0.08 * Math.sin(s * 7.1 - age * 5);
      const pr = Math.max(2, (fitted * 0.98 * edge + 8) * wob);
      rows.forEach((row, ri) => {
        const ty = y + (ri - (rows.length - 1) / 2) * fitted * 1.15;
        ctx.moveTo(x + ox + pr, ty); ctx.ellipse(x + ox, ty, pr * 1.08, pr * 0.86, 0, 0, Math.PI * 2);
      });
    }
    ctx.clip();
    const silhouetteAlpha = Math.max(0, 1 - revealT * 1.35) * 0.88;
    if (silhouetteAlpha > 0.01) {
      ctx.save(); ctx.globalAlpha *= silhouetteAlpha; ctx.filter = "blur(5px)";
      ctx.fillStyle = "#140b0f"; ctx.font = `700 ${fitted}px "${font}"`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      rows.forEach((row, ri) => { const ty = y + (ri - (rows.length - 1) / 2) * fitted * 1.15; ctx.fillText(row, x, ty); });
      ctx.restore();
    }
    ctx.globalAlpha *= 0.25 + 0.75 * Math.min(1, revealT * 1.3);
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
    return boxes;
  }
  function paintStage(ctx, win, style, time, settings, preset) {
    var _a, _b, _c, _d;
    const line = win.line, id = preset.id;
    const a = settings.intensity, age = Math.max(0, time - line.start);
    const animation = karaoke.animationFrame(win, style, time);
    const hitWindow = Math.max(0.08, Math.min(1.2, Number(style.hitMs) / 1000 || 0.38));
    const hit = (1 - Math.min(1, age / hitWindow)) ** 3 * a;
    const phase = age * 0.3 * a, fill = style.fill, base = style.base;
    const font = ((_a = settings.style) == null ? void 0 : _a.font) || preset.font;
    if (typeof document !== "undefined" && !fontRequests.has(font)) {
      fontRequests.add(font);
      (_b = document.fonts) == null ? void 0 : _b.load(`700 95px "${font}"`).catch(() => {
      });
    }
    const x = 960 + style.offsetX;
    let y = Math.max(260, Math.min(820, 540 + style.offsetY));
    const glyphs = [...line.text], vertical = id === "stageVertical" && new RegExp("\\p{Script=Han}", "u").test(line.text) && glyphs.length <= 28;
    const size = style.size * 2.8;
    const rows = [];
    if (["stageImpact", "stagePoster", "stageChrome", "stageWings", "fxPulse", "fxNeonMarquee", "fxGlassShatter", "fxParticleAssemble", "fxColorGlitch", "fxMercury", "fxMetroRun", "fxLaserEtch", "fxBarSlam", "fxSupernova", "fxLaserSlash", "fxMirrorBounce", "fxHeatWave", "fxSpotFollow", "fxHoloFloat", "fxFireRain", "fxInkBurst", "fxStarBarrage", "fxThunderFlash", "fxTornadoColumn"].includes(id) && glyphs.length > 8) {
      const cached = stageRows.get(line);
      if ((cached == null ? void 0 : cached.text) === line.text) rows.push(...cached.rows);
      else {
        let left = glyphs.slice();
        const count = glyphs.length > 30 ? 3 : 2;
        for (let i = count; i > 1; i--) {
          let cut = Math.ceil(left.length / i);
          if (wordSegments) {
            let length = 0;
            const ends = [...wordSegments.segment(left.join(""))].map((part) => length += [...part.segment].length).filter((index) => index > 0 && index < left.length);
            if (ends.length) cut = ends.sort((a2, b) => Math.abs(a2 - cut) - Math.abs(b - cut))[0];
          } else if (!new RegExp("\\p{Script=Han}", "u").test(line.text)) {
            const spaces = left.map((g, index) => g === " " ? index + 1 : 0).filter((index) => index > 0 && index < left.length);
            if (spaces.length) cut = spaces.sort((a2, b) => Math.abs(a2 - cut) - Math.abs(b - cut))[0];
          }
          // Segmenter/fallback cuts must not split a complete English word.
          const latin = /[\p{Script=Latin}\p{N}\p{M}'’‑-]/u;
          while (cut < left.length && latin.test(left[cut - 1]) && latin.test(left[cut])) cut++;
          if (cut >= left.length) break;
          rows.push(left.splice(0, cut).join(""));
        }
        rows.push(left.join(""));
        stageRows.set(line, { text: line.text, rows: rows.slice() });
      }
    } else rows.push(line.text);
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.font = `700 ${size}px "${font}"`;
    const fullSize = Math.min(size, size * 1480 / Math.max(1, ctx.measureText(line.text).width));
    const fitted = Math.min(size, size * 1480 / Math.max(1, ...rows.map((row) => ctx.measureText(row).width)), 760 / (rows.length * 1.15));
    ctx.font = `700 ${fitted}px "${font}"`;
    const width = Math.max(...rows.map((row) => ctx.measureText(row).width));
    const halfHeight = fitted * (1 + (rows.length - 1) * 1.15) / 2;
    y = styleCore.positionY(style, halfHeight, Math.max(70 + halfHeight, Math.min(1010 - halfHeight, y)));
    karaoke.applyMotion(ctx, animation, x, y);
    if (id === "fxInkBurst" && !vertical) {
      const boxes = paintFxInkBurst(ctx, { rows, font, fitted, x, y, width, halfHeight, style, base, fill, age, intensity: a });
      ctx.restore();
      return boxes;
    }
    if (id === "fxTornadoColumn" && !vertical) {
      const boxes = paintFxDragonColumn(ctx, { rows, font, fitted, x, y, width, halfHeight, style, base, fill, age, intensity: a });
      ctx.restore();
      return boxes;
    }
    const poly = (points, color, opacity = 0.5, stroke = 2, solid = false) => {
      ctx.save();
      ctx.globalAlpha *= opacity;
      ctx.shadowBlur = 0;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = stroke;
      ctx.beginPath();
      points.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
      if (solid) {
        ctx.closePath();
        ctx.fill();
      } else ctx.stroke();
      ctx.restore();
    };
    const ring = (rx, ry, rotation, alpha = 0.35, start = 0, end = Math.PI * 2) => {
      ctx.save();
      ctx.globalAlpha *= alpha;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(960, 540, rx, ry, rotation, start, end);
      ctx.stroke();
      ctx.restore();
    };
    const ghost = (tx, ty, scale, opacity, color = fill, outline = true) => {
      ctx.save();
      ctx.translate(tx, ty);
      ctx.scale(scale, scale);
      ctx.globalAlpha *= opacity;
      ctx.font = `700 ${fullSize}px "${font}"`;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.5;
      if (outline) ctx.strokeText(line.text, 0, 0);
      else ctx.fillText(line.text, 0, 0);
      ctx.restore();
    };
    if (id === "stageImpact" || id === "stagePoster") {
      poly([[64, 155], [1856, 75], [1856, 300], [64, 380]], fill, 0.2, 0, true);
      poly([[64, 800], [1856, 700], [1856, 925], [64, 1005]], fill, 0.2, 0, true);
      poly([[90, 405], [1830, 325]], base, 0.65, 4);
      if (id === "stageImpact") {
        for (const sign of [-1, 1]) poly([[960 + sign * 760, 445], [960 + sign * (805 + 40 * hit), 540], [960 + sign * 760, 635]], fill, 0.9, 10);
      } else {
        poly([[90, 820], [470, 800], [300, 975], [90, 985]], base, 0.7, 0, true);
        poly([[1450, 190], [1830, 170], [1830, 295], [1620, 310]], base, 0.7, 0, true);
      }
    }
    if (id === "stageVertical") {
      for (const sign of [-1, 1]) {
        poly([[960 + sign * 390, 120], [960 + sign * 390, 960]], fill, 0.7, 3);
        poly([[960 + sign * 440, 230], [960 + sign * 440, 850]], fill, 0.25, 14);
      }
      ring(340, 420, 0, 0.18);
    }
    if (id === "stageTunnel") {
      for (let i = 5; i > 0; i--) {
        const scale = 0.3 + i * 0.145 + Math.sin(phase) * 0.025;
        poly([[960 - 820 * scale, 540 - 430 * scale], [960 + 820 * scale, 540 - 430 * scale], [960 + 820 * scale, 540 + 430 * scale], [960 - 820 * scale, 540 + 430 * scale], [960 - 820 * scale, 540 - 430 * scale]], fill, 0.08 + i * 0.04, 2);
        if (i === 2 || i === 5) ghost(960, 145 + i * 38, scale, 0.05 + i * 0.025);
      }
    }
    if (id === "stageEcho") for (const [row, scale] of [[245, 1.08], [835, 1.08]]) ghost(960 + Math.sin(phase) * 25, row, scale, 0.32);
    if (id === "stagePrism") {
      const delta = 5 + hit * 35;
      ghost(x - delta, y + delta, 1, 0.48, "#ff4488", false);
      ghost(x + delta, y - delta, 1, 0.48, "#45e5ff", false);
      for (const sign of [-1, 1]) poly([[960 + sign * 780, 100], [960 + sign * 650, 420], [960 + sign * 800, 960]], sign === 1 ? "#45e5ff" : "#ff4488", 0.5, 3);
    }
    if (id === "stageOrbit") {
      ring(820, 310, -0.22);
      ring(760, 390, 0.22);
      ring(840, 410, 0, 0.12);
      for (const sign of [-1, 1]) {
        ctx.save();
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(960 + 820 * Math.cos(phase + sign * 2), 540 + 310 * Math.sin(phase + sign * 2), 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    if (id === "stageLaser") for (let i = 0; i < 12; i++) {
      const px = 90 + i * 158;
      poly([[960, 75], [px, 370]], fill, 0.12 + 0.05 * Math.sin(phase + i), 2);
      poly([[960, 1005], [px, 710]], fill, 0.12 + 0.05 * Math.sin(phase + i), 2);
    }
    if (id === "stageShards") for (let i = 0; i < 8; i++) {
      const theta = i * Math.PI / 4 + 0.1 * Math.sin(phase), px = 960 + Math.cos(theta) * 800, py = 540 + Math.sin(theta) * 420;
      poly([[px, py], [960 + Math.cos(theta + 0.22) * 620, 540 + Math.sin(theta + 0.22) * 330], [960 + Math.cos(theta + 0.5) * 820, 540 + Math.sin(theta + 0.5) * 420]], fill, 0.12 + i % 3 * 0.07, 2, true);
    }
    if (id === "stageWings") for (const sign of [-1, 1]) for (let i = 0; i < 6; i++) {
      const px = 960 + sign * (510 + i * 57 + hit * 10);
      poly([[px, 150 + i * 27], [px + sign * 155, 540], [px, 930 - i * 27]], fill, 0.15 + i * 0.09, 3);
    }
    if (id === "stageGold" || id === "stageChrome") for (let i = 0; i < 3; i++) {
      const ph = id === "stageChrome" ? age * 0.75 * (0.4 + 0.6 * a) : phase;
      const inset = 80 + i * 30 + Math.sin(ph + i) * 6;
      poly([[inset, 320 - i * 55], [inset, 140 + i * 25], [1920 - inset, 140 + i * 25], [1920 - inset, 320 - i * 55]], fill, 0.3 + i * 0.2, 2);
      poly([[inset, 760 + i * 55], [inset, 940 - i * 25], [1920 - inset, 940 - i * 25], [1920 - inset, 760 + i * 55]], fill, 0.3 + i * 0.2, 2);
    }
    if (id === "stageChrome") {
      const h2 = (1 - Math.min(1, age / 0.28)) ** 3 * (0.4 + 0.6 * a);
      ctx.translate(x, y);
      ctx.scale(1 + h2 * 0.08, 1 + h2 * 0.08);
      ctx.translate(-x, -y);
    }
    if (id === "stageRadar") {
      for (let i = 0; i < 4; i++) ring(470 + i * 105, 230 + i * 60, 0, 0.13 + i * 0.04, phase + i * 0.45, phase + i * 0.45 + Math.PI * 1.35);
      for (const sign of [-1, 1]) poly([[960 + sign * 860, 460], [960 + sign * 860, 620]], fill, 0.65, 5);
    }
    if (id === "stageWave") for (const sign of [-1, 1]) for (let row = 0; row < 6; row++) {
      const points = [];
      for (let i = 0; i <= 30; i++) points.push([70 + i * 59.3, 540 + sign * (220 + row * 34 + 35 * Math.sin(i * 0.23 + phase + row * 0.28))]);
      poly(points, fill, 0.14 + row * 0.08, 2);
    }
    const k = 0.4 + 0.6 * a;
    let fxAlpha = 1, fxDX = 0, fxDY = 0;
    let textScaleX = 1, textScaleY = 1, textRot = 0, textSkewX = 0;
    if (id === "fxPulse") {
      const pulseWin = Math.max(0.1, Math.min(1.2, Number(style.hitMs) / 1000 || 0.42));
      const h2 = (1 - Math.min(1, age / pulseWin)) ** 3 * k;
      const beat = Math.max(0, Math.cos(age * Math.PI * 4)) ** 10 * 0.45 * k;
      const p = Math.min(1, h2 + beat);
      for (const sign of [-1, 1]) {
        poly([[960 + sign * 740, 430], [960 + sign * (800 + 90 * p), 540], [960 + sign * 740, 650]], fill, 0.5 + 0.5 * p, 6 + 14 * p);
        poly([[960 + sign * 700, 470], [960 + sign * (735 + 40 * p), 540], [960 + sign * 700, 610]], base, 0.35 + 0.5 * p, 3);
      }
      const bar = 300 + 1200 * p;
      poly([[960 - bar / 2, 95], [960 + bar / 2, 95], [960 + bar / 2 - 30, 95 + 18 + 30 * p], [960 - bar / 2 + 30, 95 + 18 + 30 * p]], fill, 0.25 + 0.6 * p, 0, true);
      poly([[960 - bar / 2 + 30, 985 - 18 - 30 * p], [960 + bar / 2 - 30, 985 - 18 - 30 * p], [960 + bar / 2, 985], [960 - bar / 2, 985]], fill, 0.25 + 0.6 * p, 0, true);
      const pulseScale = 1 + 0.20 * h2 + 0.14 * beat;
      textScaleX = pulseScale; textScaleY = pulseScale;
      fxDY -= 32 * beat;
      textRot = Math.sin(age * 30) * 0.02 * h2;
    }
    if (id === "fxNeonMarquee") {
      const L = 70, T = 60, R = 1850, B = 1020, per = 2 * (R - L + (B - T));
      ctx.save();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 2;
      ctx.globalAlpha *= 0.22;
      ctx.strokeRect(L, T, R - L, B - T);
      ctx.restore();
      ctx.save();
      ctx.strokeStyle = fill;
      ctx.lineWidth = 7;
      ctx.lineCap = "round";
      ctx.shadowColor = fill;
      ctx.shadowBlur = 22;
      (_c = ctx.setLineDash) == null ? void 0 : _c.call(ctx, [per * 0.09, per * 0.24]);
      ctx.lineDashOffset = -(age / 2.4) * per * (0.6 + 0.4 * k);
      ctx.strokeRect(L, T, R - L, B - T);
      ctx.strokeStyle = base;
      ctx.lineWidth = 3;
      ctx.shadowBlur = 10;
      (_d = ctx.setLineDash) == null ? void 0 : _d.call(ctx, [per * 0.03, per * 0.3]);
      ctx.lineDashOffset = -(age / 2.4) * per * (0.6 + 0.4 * k) - per * 0.03;
      ctx.strokeRect(L, T, R - L, B - T);
      ctx.restore();
      ctx.save();
      ctx.shadowColor = fill;
      ctx.shadowBlur = 26 * k;
      ctx.strokeStyle = fill;
      ctx.lineWidth = 4;
      ctx.globalAlpha *= 0.75;
      rows.forEach((row, index) => ctx.strokeText(row, x, y + (index - (rows.length - 1) / 2) * fitted * 1.15));
      ctx.restore();
      const neonFlicker = 0.84 + 0.16 * Math.sin(age * 17) * Math.sin(age * 5.3);
      fxAlpha = Math.max(0.72, Math.min(1, neonFlicker));
      const neonPulse = 1 + 0.035 * Math.sin(age * 2.6) * k;
      textScaleX = neonPulse; textScaleY = neonPulse;
      textSkewX = Math.sin(age * 1.8) * 0.028 * k;
      fxDX += Math.sin(age * 2.2) * 5 * k;
    }
    if (id === "fxGlassShatter") {
      const t = Math.min(1, age / 0.7), ease = 1 - (1 - t) ** 3, fade = 0.06 + 0.7 * (1 - t) ** 1.5;
      for (let i = 0; i < 16; i++) {
        const th = i * Math.PI * 2 / 16 + hash(i) * 0.3, r0 = 120 + hash(i + 20) * 120, r = r0 + ease * (380 + hash(i + 40) * 360) * k;
        const cx = 960 + Math.cos(th) * r * 1.6, cy = 540 + Math.sin(th) * r * 0.9, s = 40 + hash(i + 60) * 70, rot = th + ease * (hash(i + 80) - 0.5) * 3;
        const pts = [0, 2.1, 4.2].map((o) => [cx + Math.cos(rot + o) * s * (o ? 1 : 1.4), cy + Math.sin(rot + o) * s * (o ? 0.8 : 1)]);
        poly(pts, i % 3 ? fill : base, fade * (i % 3 ? 0.9 : 0.6), 0, true);
        poly([...pts, pts[0]], base, fade, 1.5);
      }
      if (t < 1) for (let i = 0; i < 6; i++) {
        const th = i * 1.05 + 0.3;
        poly([[x, y], [x + Math.cos(th) * (200 + 400 * ease), y + Math.sin(th) * (110 + 220 * ease)]], base, (1 - t) * 0.7, 2);
      }
      if (t < 1) {
        const env = (1 - t) ** 1.5 * k;
        ctx.save();
        ctx.font = `700 ${fitted}px "${font}"`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        for (let band = 0; band < 6; band++) {
          const bh = (halfHeight * 2 + 24) / 6, top = y - halfHeight - 12 + band * bh;
          const sh = (hash(band * 3 + Math.floor(age * 26)) - 0.5) * 96 * env;
          const rot = (hash(band + 11) - 0.5) * 0.14 * env;
          ctx.save(); ctx.beginPath(); ctx.rect(0, top, 1920, bh); ctx.clip();
          ctx.translate(sh, 0); ctx.translate(x, y); ctx.rotate(rot); ctx.translate(-x, -y);
          ctx.globalAlpha *= 0.55 * env + 0.1; ctx.fillStyle = band % 2 ? fill : base;
          rows.forEach((row, ri) => ctx.fillText(row, x, y + (ri - (rows.length - 1) / 2) * fitted * 1.15));
          ctx.restore();
        }
        ctx.restore();
      }
      const h2 = (1 - Math.min(1, age / 0.3)) ** 3 * k;
      textScaleX = textScaleY = 1 + 0.24 * h2 + 0.02 * Math.sin(age * 28) * (1 - t);
      textRot = Math.sin(age * 46) * 0.035 * h2;
      fxDY = -55 * h2;
    }
    if (id === "fxParticleAssemble") {
      // 对标剪映「汇聚」500ms：光点沿旋涡轨迹加速收拢，落定瞬间爆出光环与余尘
      const assembleDur = Math.max(0.36, Math.min(0.8, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.45));
      const t = Math.min(1, age / assembleDur), ease = 1 - (1 - t) ** 4;
      ctx.save();
      ctx.globalAlpha *= Math.max(0, 1 - t) * 0.55 * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(x, y, 46 + ease * width * 0.58, 20 + ease * halfHeight * 0.86, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
      const settleT = Math.max(0, Math.min(1, (age - assembleDur) / 0.26));
      if (age >= assembleDur && settleT < 1) {
        ctx.save();
        ctx.globalAlpha *= (1 - settleT) * 0.75 * k;
        ctx.shadowColor = fill; ctx.shadowBlur = 18 * k;
        ctx.strokeStyle = base; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.ellipse(x, y, width * 0.34 + settleT * width * 0.44, halfHeight * 0.5 + settleT * halfHeight * 0.8, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }
      if (t < 1) {
        for (let i = 0; i < 36; i++) {
          const th = hash(i) * Math.PI * 2, far = 700 + hash(i + 30) * 420;
          const p = Math.max(0, Math.min(1, (t - hash(i + 12) * 0.18) / 0.82));
          if (p <= 0 || p >= 1) continue;
          const pe = 1 - (1 - p) ** 4, rad = far * (1 - pe), swirl = th + (1 - pe) * (1.5 + hash(i + 18) * 1.4);
          const tx = x + (hash(i + 60) - 0.5) * width * 0.9, ty = y + (hash(i + 90) - 0.5) * halfHeight * 1.45;
          const px = tx + Math.cos(swirl) * rad, py = ty + Math.sin(swirl) * rad * 0.58;
          const tailR = far * (1 - Math.max(0, pe - 0.08));
          const tx2 = tx + Math.cos(swirl + 0.2) * tailR, ty2 = ty + Math.sin(swirl + 0.2) * tailR * 0.58;
          const ps = 0.6 + 0.4 * k;
          ctx.save();
          ctx.globalAlpha *= Math.min(1, p * 3.2) * (1 - pe * 0.25) * 0.92;
          ctx.strokeStyle = i % 2 ? fill : base; ctx.lineWidth = 1.4 + 2.2 * (1 - pe);
          ctx.beginPath(); ctx.moveTo(tx2, ty2); ctx.lineTo(px, py); ctx.stroke();
          ctx.fillStyle = i % 3 === 0 ? "#ffffff" : i % 2 ? fill : base;
          ctx.shadowColor = fill; ctx.shadowBlur = (8 + 8 * (1 - pe)) * k;
          ctx.beginPath(); ctx.arc(px, py, (2.4 + hash(i + 5) * 3.4) * (0.5 + 0.5 * (1 - pe)) * ps, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
      } else {
        // 落定后只保留少量环绕余尘，避免常驻高开销粒子
        for (let i = 0; i < 10; i++) {
          const orbit = age * (0.5 + hash(i + 2) * 0.5) + i * 0.9;
          const px = x + Math.cos(orbit) * (width * 0.52 + 14 + 8 * Math.sin(age * 1.7 + i));
          const py = y + Math.sin(orbit * 1.2) * halfHeight * 0.85 + Math.sin(age * 2.1 + i * 2) * 8;
          ctx.save();
          ctx.globalAlpha *= 0.3 + 0.2 * Math.sin(age * 2.4 + i * 1.3);
          ctx.fillStyle = i % 2 ? fill : base;
          ctx.beginPath(); ctx.arc(px, py, 1.8 + hash(i + 8) * 1.4, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        }
      }
      fxAlpha = 1;
    }
    if (id === "fxColorGlitch") {
      const glitchWin = Math.max(0.08, Math.min(1.2, Number(style.windowMs) / 1000 || 0.35));
      const g = age < glitchWin ? (1 - age / glitchWin) ** 1.5 * k : 0;
      if (g > 0) {
        const delta = 8 + g * 42;
        for (let band = 0; band < 5; band++) {
          const top = y - halfHeight - 10 + band * (halfHeight * 2 + 20) / 5, shift = (hash(band + Math.floor(age * 30)) - 0.5) * 60 * g;
          ctx.save();
          ctx.beginPath();
          ctx.rect(0, top, 1920, (halfHeight * 2 + 20) / 5);
          ctx.clip();
          ctx.globalAlpha *= 0.6;
          ctx.shadowBlur = 0;
          for (const [dx2, col] of [[-delta, "#ff2d8a"], [delta, "#45e5ff"]]) {
            ctx.fillStyle = col;
            rows.forEach((row, index) => ctx.fillText(row, x + dx2 + shift, y + (index - (rows.length - 1) / 2) * fitted * 1.15));
          }
          ctx.restore();
        }
        for (const sign of [-1, 1]) poly([[x + sign * (width / 2 + 40), y - halfHeight], [x + sign * (width / 2 + 140), y + halfHeight]], sign > 0 ? "#45e5ff" : "#ff2d8a", 0.8 * g / k, 3);
        fxDX += Math.sin(age * 90) * 16 * g;
        textSkewX += Math.sin(age * 47) * 0.1 * g;
        textRot += Math.sin(age * 33) * 0.02 * g;
      }
    }
    if (id === "fxMercury") {
      const mk = Math.max(k, 0.75);
      const slow = age * 0.7 * mk;
      for (let i = 0; i < 2; i++) {
        const inset = 95 + i * 36 + Math.sin(slow + i) * 8;
        poly([[inset, 300 - i * 40], [inset, 155 + i * 20], [1920 - inset, 155 + i * 20], [1920 - inset, 300 - i * 40]], fill, 0.32 + i * 0.2, 2);
        poly([[inset, 780 + i * 40], [inset, 925 - i * 20], [1920 - inset, 925 - i * 20], [1920 - inset, 780 + i * 40]], fill, 0.32 + i * 0.2, 2);
      }
      const band = Math.sin(slow) * 520;
      poly([[960 + band - 90, y - halfHeight - 24], [960 + band + 50, y - halfHeight - 24], [960 + band + 140, y + halfHeight + 24], [960 + band - 10, y + halfHeight + 24]], fill, 0.18 + 0.1 * mk, 0, true);
      poly([[960 - band - 50, y - halfHeight - 24], [960 - band + 90, y - halfHeight - 24], [960 - band + 10, y + halfHeight + 24], [960 - band - 140, y + halfHeight + 24]], base, 0.14 + 0.08 * mk, 0, true);
      const hitT = Math.min(1, age / 0.22);
      const h2 = (1 - hitT) ** 2 * mk;
      if (age < 0.22) ghost(x, y, 1 + 0.18 * h2, 0.35 * h2, fill, false);
      for (let i = 0; i < 16; i++) {
        const th = hash(i) * Math.PI * 2;
        const edgeR = Math.max(width, halfHeight * 2) * 0.55 + 20;
        const splash = age < 0.55;
        const life = splash ? Math.min(1, age / 0.55) : (age * (0.15 + hash(i + 4) * 0.2) + hash(i + 7)) % 1;
        const dist = splash ? (40 + hash(i + 2) * 220) * (1 - (1 - life) ** 2) * mk : 30 + hash(i + 2) * 50;
        const px = x + Math.cos(th) * (edgeR * 0.35 + dist);
        const py = y + Math.sin(th) * (halfHeight * 0.55 + dist * 0.55) - (splash ? life * 40 : Math.sin(age * 1.4 + i) * 8);
        if (Math.abs(px - x) < width * 0.28 && Math.abs(py - y) < halfHeight * 0.55) continue;
        if (!splash && i >= 6) continue;
        const alpha = splash ? 0.85 * (1 - life) * mk : 0.28 + 0.15 * Math.sin(age * 3 + i);
        const r = splash ? 3 + hash(i + 9) * 5 * (1 - life * 0.5) : 2 + hash(i + 9) * 2.5;
        ctx.save();
        ctx.globalAlpha *= alpha;
        ctx.fillStyle = i % 2 ? fill : base;
        ctx.shadowColor = fill;
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
        if (splash && life < 0.7) {
          ctx.globalAlpha *= 0.5;
          ctx.strokeStyle = fill;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px - Math.cos(th) * 14, py - Math.sin(th) * 10);
          ctx.stroke();
        }
        ctx.restore();
      }
      const bt = Math.min(1, age / 0.6), bEnv = (1 - bt) ** 2, bounce = Math.cos(bt * Math.PI * 2.5) * bEnv * k;
      textScaleX = 1 + 0.26 * bounce + 0.12 * h2;
      textScaleY = 1 - 0.14 * bounce + 0.12 * h2;
      fxDY -= 26 * bounce;
    }
    if (id === "fxMetroRun") {
      const t = Math.min(1, age / 0.55), ease = 1 - (1 - t) ** 3;
      const trackY = y + halfHeight + 48;
      const pts = [];
      for (let i = 0; i <= 12; i++) {
        const px = 140 + i * 136;
        const py = trackY + (i % 2 ? 18 : -10) * (0.4 + 0.6 * k);
        pts.push([px, py]);
      }
      poly(pts, fill, 0.55, 3);
      poly(pts.map(([px, py]) => [px, py + 10]), base, 0.25, 8);
      for (let i = 0; i <= 12; i += 2) {
        const px = 140 + i * 136, py = trackY + (i % 2 ? 18 : -10) * (0.4 + 0.6 * k);
        const lit = t < 1 ? i / 12 < t ? 0.95 : 0.25 : 0.35 + 0.25 * Math.sin(age * 4 + i);
        ctx.save();
        ctx.globalAlpha *= lit;
        ctx.fillStyle = i % 4 === 0 ? base : fill;
        ctx.beginPath();
        ctx.arc(px, py, 5 + 2 * (i % 4 === 0), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      textScaleX = Math.max(0.72, 1 - (1 - ease) * 0.16 * k);
      textSkewX = -(1 - ease) * 0.12 * k;
      fxDX = (1 - ease) * -720 * k + Math.sin(age * 2.4) * 5 * k;
    }
    if (id === "fxLaserEtch") {
      const t = Math.min(1, age / 0.7), ease = 1 - (1 - t) ** 2;
      const etchX = x - width / 2 - 40 + (width + 80) * ease;
      poly([[etchX, y - halfHeight - 30], [etchX, y + halfHeight + 30]], fill, 0.85, 2);
      poly([[etchX - 18, y - halfHeight - 8], [etchX + 18, y - halfHeight - 8], [etchX, y - halfHeight - 28]], fill, 0.7, 0, true);
      for (let i = 0; i < 6; i++) {
        const py = y - halfHeight + halfHeight * 2 * (i / 5);
        ctx.save();
        ctx.globalAlpha *= 0.5 + 0.5 * (1 - t);
        ctx.fillStyle = base;
        ctx.shadowColor = fill;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(etchX + (hash(i) - 0.5) * 10, py, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      poly([[etchX - 90, y - halfHeight - 4], [etchX, y - halfHeight - 4], [etchX, y + halfHeight + 4], [etchX - 90, y + halfHeight + 4]], fill, 0.08 * (1 - t * 0.5), 0, true);
      fxAlpha = 0.96 + 0.04 * Math.sin(age * 18);
    }
    if (id === "fxBarSlam") {
      const slamWin = Math.max(0.1, Math.min(1.2, Number(style.hitMs) / 1000 || 0.4));
      const t = Math.min(1, age / slamWin), ease = 1 - (1 - t) ** 3;
      const barW = Math.min(1680, width + 220), barH = halfHeight * 2 + 70;
      const fromX = -barW, toX = x - barW / 2, bx = fromX + (toX - fromX) * ease;
      const slamT = Math.min(1, age / (slamWin * 1.05)), slamEnv = (1 - slamT) ** 2;
      const by = y - barH / 2 + Math.sin(age * 55) * 12 * slamEnv * k;
      poly([[bx, by], [bx + barW, by], [bx + barW, by + barH], [bx, by + barH]], fill, 0.22 + 0.2 * k, 0, true);
      poly([[bx, by], [bx + barW, by], [bx + barW, by + 10], [bx, by + 10]], base, 0.55, 0, true);
      poly([[bx, by + barH - 10], [bx + barW, by + barH - 10], [bx + barW, by + barH], [bx, by + barH]], base, 0.35, 0, true);
      textScaleX = textScaleY = 1 + 0.42 * slamEnv * k;
      fxDY = -150 * slamEnv * k;
      textRot = Math.sin(age * 42) * 0.05 * slamEnv * k;
      fxDX += Math.sin(age * 70) * 14 * slamEnv * k + Math.sin(age * 9) * 2.4 * k;
    }
    if (id === "fxSupernova") {
      const t = Math.min(1, age / 0.55), ease = 1 - (1 - t) ** 3;
      for (let i = 0; i < 4; i++) {
        const r = 80 + i * 70 + ease * (280 + i * 90) * k;
        const alpha = (0.55 - i * 0.1) * (1 - ease * 0.65);
        ring(r * 1.55, r * 0.85, i * 0.15, Math.max(0, alpha), 0, Math.PI * 2);
      }
      for (let i = 0; i < 12; i++) {
        const th = i * Math.PI * 2 / 12 + phase * 0.5, rr = 40 + ease * (220 + hash(i) * 180) * k;
        ctx.save();
        ctx.globalAlpha *= 0.7 * (1 - ease) + 0.12;
        ctx.fillStyle = i % 2 ? fill : base;
        ctx.beginPath();
        ctx.arc(x + Math.cos(th) * rr, y + Math.sin(th) * rr * 0.55, 3 + hash(i + 3) * 3 * (1 - ease * 0.5), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      const h2 = (1 - Math.min(1, age / 0.35)) ** 3 * k;
      const grow = 0.15 + 0.85 * ease;
      const pulse = 1 + Math.sin(age * 2.5) * 0.025 * k;
      ctx.translate(x, y);
      ctx.rotate((1 - ease) * Math.sin(age * 18) * 0.06 * k);
      ctx.scale(grow * pulse * (1 + h2 * 0.12), grow * pulse * (1 + h2 * 0.12));
      ctx.translate(-x, -y);
      fxAlpha = 0.12 + 0.88 * ease;
    }
    if (id === "fxLaserSlash") {
      // 对标剪映刀光类 500ms：主刀光斜切 + 副刀光交叉收束，尾部火花与字块分离
      const slashDur = Math.max(0.38, Math.min(0.72, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.4));
      const t = Math.min(1, age / slashDur), ease = 1 - (1 - t) ** 3;
      const slash = ease;
      const cx0 = 140 + slash * 1640, cy0 = 140 + slash * 800;
      const thick = 15 + 13 * (1 - Math.abs(slash - 0.5) * 2);
      const dx = 70, dy = -55;
      // 刀光拖尾：宽幅柔光 + 锐利光芯
      ctx.save();
      ctx.globalAlpha *= 0.28 * (1 - t * 0.35) * k;
      ctx.strokeStyle = fill; ctx.lineWidth = thick * 3.4; ctx.lineCap = "round"; ctx.shadowColor = fill; ctx.shadowBlur = 28 * k;
      ctx.beginPath(); ctx.moveTo(cx0 - 190, cy0 + 153); ctx.lineTo(cx0, cy0); ctx.stroke();
      ctx.restore();
      poly([[cx0 - dx, cy0 - dy - thick], [cx0 + dx, cy0 + dy - thick], [cx0 + dx, cy0 + dy + thick], [cx0 - dx, cy0 - dy + thick]], fill, 0.5 + 0.4 * k * (1 - t * 0.4), 0, true);
      poly([[cx0 - dx * 1.45, cy0 - dy * 1.45], [cx0 + dx * 1.45, cy0 + dy * 1.45]], base, 0.88 * (1 - t * 0.25), 3);
      // 副刀光反方向交叉，在句末同一点合拢
      const s2 = Math.max(0, Math.min(1, (t - 0.24) / 0.76));
      if (s2 > 0) {
        const sx2 = 1770 - (1 - (1 - (1 - s2) ** 2)) * 760, sy2 = 170 + (1 - (1 - (1 - s2) ** 2)) * 700;
        poly([[sx2 - dx * 0.75, sy2 + dy * 0.75], [sx2 + dx * 0.75, sy2 - dy * 0.75]], base, 0.65 * (1 - t * 0.3), 2);
      }
      // 刀锋处的星芒与飞溅火花
      ctx.save();
      ctx.globalAlpha *= 0.85 * (1 - t * 0.45);
      ctx.fillStyle = base; ctx.shadowColor = fill; ctx.shadowBlur = 16 * k;
      ctx.beginPath(); ctx.arc(cx0, cy0, 5 + 3 * (1 - t), 0, Math.PI * 2); ctx.fill();
      for (let i = 0; i < 12; i++) {
        const back = 0.1 + hash(i + 2) * 0.75, spread = (hash(i + 5) - 0.5) * 44 * (0.6 + back);
        const px = cx0 - dx * 2.1 * back - dy * 0.12 * spread / 20, py = cy0 - dy * 2.1 * back + dx * 0.12 * spread / 20;
        const rr = (2.2 + hash(i + 8) * 3.2) * (0.4 + back);
        ctx.fillStyle = i % 3 === 0 ? "#ffffff" : i % 2 ? fill : base;
        ctx.beginPath(); ctx.arc(px, py, rr, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      // 被刀光切开的文字左右分离残影
      const split = (1 - Math.min(1, age / (slashDur * 0.78))) ** 2 * 62 * k;
      if (split > 0.5) {
        ghost(x - split, y, 1, 0.36 * (split / 62), fill, false);
        ghost(x + split, y, 1, 0.36 * (split / 62), fill, false);
      }
      const h2 = (1 - Math.min(1, age / (slashDur * 0.6))) ** 3 * k;
      const open = Math.max(0, 1 - age / slashDur);
      textScaleX = 1 + 0.22 * open * k + 0.06 * h2;
      textScaleY = 1 + 0.06 * h2 - 0.08 * open * k;
      textRot = -0.06 * open * k;
      textSkewX = 0.05 * open * k;
      fxDX += Math.sin(age * 36) * 5 * open * k;
      fxAlpha = 0.78 + 0.22 * Math.min(1, age / (slashDur * 0.45));
    }
    if (id === "fxMirrorBounce") {
      const t = Math.min(1, age / 0.55), ease = 1 - (1 - t) ** 3;
      let sep;
      if (t < 0.35) sep = 160 * (1 - t / 0.35);
      else sep = 40 + (t - 0.35) / 0.65 * 220;
      const fade = t < 0.35 ? 0.45 : 0.45 * (1 - (t - 0.35) / 0.65);
      if (fade > 0.02) {
        ctx.save();
        ctx.globalAlpha *= fade * k;
        ctx.fillStyle = fill; ctx.strokeStyle = fill; ctx.lineWidth = 1.5;
        ctx.font = `700 ${fitted}px "${font}"`;
        rows.forEach((row, ri) => {
          const ry = (ri - (rows.length - 1) / 2) * fitted * 1.15;
          ctx.save(); ctx.translate(x, y - sep); ctx.scale(1, -1); ctx.fillText(row, 0, -ry); ctx.restore();
          ctx.save(); ctx.translate(x, y + sep); ctx.scale(1, -1); ctx.fillText(row, 0, ry); ctx.restore();
        });
        ctx.restore();
      }
      if (t < 0.55) poly([[x - width / 2 - 40, y], [x + width / 2 + 40, y]], fill, 0.45 * (1 - t / 0.55), 3);
      const mb = Math.min(1, age / 0.55), me = (1 - mb) ** 2, bounce = Math.cos(mb * Math.PI * 3) * me * k;
      textScaleX = 1 + 0.26 * bounce; textScaleY = 1 - 0.18 * bounce;
      fxDY -= 28 * bounce;
      fxAlpha = 0.72 + 0.28 * Math.min(1, ease * 1.2);
    }
    if (id === "fxHeatWave") {
      // 热浪类 500ms：先升温入场，再保持低频热气扭曲与上升热尘
      const heatDur = Math.max(0.34, Math.min(0.72, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.4));
      const heatT = Math.min(1, age / heatDur), heatEase = 1 - (1 - heatT) ** 3, heatBoost = 1 + (1 - heatEase) * 0.9;
      const slow = age * 1.25 * k;
      ctx.save();
      ctx.globalAlpha *= (0.12 + 0.12 * heatEase) * k;
      const hg = ctx.createLinearGradient(0, y + halfHeight * 0.35, 0, y + halfHeight + 170);
      hg.addColorStop(0, "rgba(255,120,60,0)"); hg.addColorStop(0.72, fill); hg.addColorStop(1, "rgba(255,60,20,0)");
      ctx.fillStyle = hg; ctx.fillRect(x - width * 0.68, y + halfHeight * 0.35, width * 1.36, halfHeight + 170);
      ctx.restore();
      for (const sign of [-1, 1]) for (let row = 0; row < 6; row++) {
        const points = [];
        for (let i = 0; i <= 30; i++) {
          const px = 80 + i * 60;
          const py = y + sign * (halfHeight + 28 + row * 19)
            + Math.sin(i * 0.34 + slow + row * 0.45) * (11 + 12 * (heatBoost - 1)) * k
            + Math.sin(i * 0.12 - slow * 0.75 + row * 1.1) * 8 * k;
          points.push([px, py]);
        }
        poly(points, row < 2 ? base : fill, Math.max(0.04, (0.17 - row * 0.018) * heatBoost), 1.6 + row * 0.35);
      }
      for (let i = 0; i < 16; i++) {
        const px = x - width / 2 - 30 + hash(i) * (width + 60) + Math.sin(age * 1.9 + i * 1.7) * 14 * k;
        const rise = (age * (0.36 + hash(i + 2) * 0.55) + hash(i + 5)) % 1;
        const py = y + halfHeight + 52 - rise * (halfHeight * 2 + 130);
        const rr = (2 + hash(i + 8) * 2.8) * (0.6 + 0.4 * heatBoost);
        ctx.save();
        ctx.globalAlpha *= 0.4 * (1 - rise) * heatBoost;
        ctx.fillStyle = i % 3 === 0 ? "#fff1d6" : i % 2 ? fill : base;
        ctx.shadowColor = fill; ctx.shadowBlur = 8 * k;
        ctx.beginPath(); ctx.arc(px, py, rr, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      const breath = Math.sin(slow * 1.4);
      textScaleX = 1 + breath * 0.025 * k + 0.14 * (1 - heatEase) * k;
      textScaleY = 1 - breath * 0.055 * k + 0.24 * (1 - heatEase) * k;
      textRot = Math.sin(slow * 0.7) * 0.018 * k;
      fxDX = Math.sin(slow * 1.5) * 11 * k;
      fxDY = 34 * (1 - heatEase) * k + Math.sin(slow * 2.1) * 6 * k;
      fxAlpha = 0.25 + 0.75 * heatEase;
    }
    if (id === "fxSpotFollow") {
      // 聚光追光：500ms 开灯入场，亮区随扫色进度从左到右逐字追踪
      const spotDur = Math.max(0.36, Math.min(0.72, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.45));
      const st = Math.min(1, age / spotDur), se = 1 - (1 - st) ** 3;
      const totalGlyphs = Math.max(1, [...line.text].length);
      const midProgress = glyphProgress(line, time, style.sweepMode, Math.floor((totalGlyphs - 1) / 2));
      const follow = Math.max(0, Math.min(1, Number.isFinite(midProgress) ? midProgress : 0.5));
      const sx = x + (follow - 0.5) * width * 0.78 + Math.sin(age * 0.9) * 16 * k;
      const sy = y + Math.cos(age * 0.8) * 34 * k;
      const dark = "#05060a";
      const rx = Math.max(420, width / 2 + 150), ry = Math.max(160, halfHeight + 88);
      // 四周压暗，保留中心圆形亮区
      poly([[0, 0], [1920, 0], [1920, sy - ry], [0, sy - ry]], dark, 0.48, 0, true);
      poly([[0, sy + ry], [1920, sy + ry], [1920, 1080], [0, 1080]], dark, 0.48, 0, true);
      poly([[0, sy - ry], [sx - rx, sy - ry], [sx - rx, sy + ry], [0, sy + ry]], dark, 0.44, 0, true);
      poly([[sx + rx, sy - ry], [1920, sy - ry], [1920, sy + ry], [sx + rx, sy + ry]], dark, 0.44, 0, true);
      // 顶部追光光锥与舞台地面光斑
      poly([[sx - 26, 0], [sx + 26, 0], [sx + rx * 0.92, sy + ry * 0.34], [sx - rx * 0.92, sy + ry * 0.34]], fill, (0.055 + 0.075 * k) * (0.4 + 0.6 * se), 0, true);
      poly([[sx - 12, 0], [sx + 12, 0], [sx + rx * 0.5, sy + ry * 0.2], [sx - rx * 0.5, sy + ry * 0.2]], base, (0.05 + 0.055 * k) * se, 0, true);
      ctx.save();
      ctx.globalAlpha *= (0.14 + 0.16 * se) * k;
      ctx.fillStyle = fill;
      ctx.beginPath(); ctx.ellipse(sx, sy + ry * 0.46, rx * 0.68, ry * 0.24, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      // 光束中的浮尘
      for (let i = 0; i < 14; i++) {
        const fall = (age * (0.1 + hash(i + 4) * 0.12) + hash(i + 9)) % 1;
        const py = fall * (sy + ry * 0.3);
        const beamW = 34 + (rx * 1.25) * (py / Math.max(1, sy + ry * 0.3));
        const px = sx + (hash(i + 2) - 0.5) * beamW + Math.sin(age * 1.6 + i) * 12;
        ctx.save();
        ctx.globalAlpha *= 0.32 * (1 - fall) * se;
        ctx.fillStyle = i % 2 ? fill : base;
        ctx.beginPath(); ctx.arc(px, py, 1.6 + hash(i + 7) * 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      ring(rx * 0.56, ry * 0.7, 0, 0.36, 0, Math.PI * 2);
      ring(rx * 0.35, ry * 0.45, age * 0.2, 0.22, 0, Math.PI * 2);
      poly([[sx - rx * 0.38, sy - ry * 0.32], [sx + rx * 0.38, sy - ry * 0.32], [sx + rx * 0.44, sy + ry * 0.34], [sx - rx * 0.44, sy + ry * 0.34]], fill, 0.08 + 0.07 * k, 0, true);
      const spotPulse = 1 + 0.12 * (1 - se) * k + Math.sin(age * 1.8) * 0.025 * k;
      fxDX = (sx - x) * 0.2;
      fxDY = (sy - y) * 0.2 + 26 * (1 - se) * k + Math.sin(age * 2.1) * 4 * k;
      textRot = ((sx - x) / Math.max(1, width)) * 0.035;
      textScaleX = spotPulse; textScaleY = spotPulse;
      fxAlpha = 0.3 + 0.7 * se;
    }
    if (id === "fxHoloFloat") {
      // 全息悬浮：500ms 投影开机，基座光环/光锥/扫描束 + RGB 色散微故障
      const holoDur = Math.max(0.36, Math.min(0.72, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.45));
      const ht = Math.min(1, age / holoDur), he = 1 - (1 - ht) ** 3;
      const scanY = (age * 96 * k) % 1080;
      ctx.save();
      ctx.globalAlpha *= (0.08 + 0.09 * he) * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 1;
      for (let i = 0; i < 16; i++) {
        const ly = (scanY + i * 64) % 1080;
        ctx.beginPath(); ctx.moveTo(70, ly); ctx.lineTo(1850, ly); ctx.stroke();
      }
      ctx.restore();
      ctx.save();
      ctx.globalAlpha *= (0.08 + 0.06 * he) * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 1;
      for (let i = 0; i < 6; i++) {
        const gx = 160 + i * 320 + Math.sin(age * 0.8 + i) * 8;
        ctx.beginPath(); ctx.moveTo(gx, 110); ctx.lineTo(gx + 34, 970); ctx.stroke();
      }
      ctx.restore();
      // 底部投影基座与向上光锥
      const baseY = y + halfHeight + Math.max(58, fitted * 0.68);
      ctx.save();
      ctx.globalAlpha *= (0.34 + 0.44 * he) * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 2; ctx.shadowColor = fill; ctx.shadowBlur = 14 * k;
      ctx.beginPath(); ctx.ellipse(x, baseY, Math.max(128, width * 0.34), 16, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.globalAlpha *= 0.55;
      ctx.beginPath(); ctx.ellipse(x, baseY, Math.max(66, width * 0.19), 9, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
      poly([[x - width * 0.3, baseY], [x + width * 0.3, baseY], [x + width * 0.64, y - halfHeight - 22], [x - width * 0.64, y - halfHeight - 22]], fill, (0.045 + 0.045 * k) * (0.35 + 0.65 * he), 0, true);
      // 左右全息投影括角
      const bw = width / 2 + 46, bh = halfHeight + 26;
      for (const sxSign of [-1, 1]) {
        const bx = x + sxSign * bw;
        poly([[bx, y - bh], [bx - sxSign * 34, y - bh]], base, 0.55 * he, 3);
        poly([[bx, y - bh], [bx, y - bh + 34]], base, 0.55 * he, 3);
        poly([[bx, y + bh], [bx - sxSign * 34, y + bh]], base, 0.55 * he, 3);
        poly([[bx, y + bh], [bx, y + bh - 34]], base, 0.55 * he, 3);
      }
      // 扫描束
      const beamY = y - halfHeight - 16 + ((age * 0.85 * k) % 1) * (halfHeight * 2 + 32);
      ctx.save();
      ctx.globalAlpha *= (0.32 + 0.3 * he) * k;
      ctx.fillStyle = base; ctx.shadowColor = fill; ctx.shadowBlur = 16 * k;
      ctx.fillRect(x - width / 2 - 34, beamY, width + 68, 2.4);
      ctx.restore();
      // 全息重影与瞬时横向撕裂
      const tear = hash(Math.floor(age * 12)) > 0.76 ? (hash(Math.floor(age * 12) + 5) - 0.5) * 22 : 0;
      ghost(x + 8 + tear, y + 4, 1.02, (0.1 + 0.12 * he) * k, "#58f5ff", true);
      ghost(x - 8 + tear, y - 3, 1.02, (0.08 + 0.1 * he) * k, "#ff6ad5", true);
      fxDX += tear * k;
      fxDY += Math.sin(age * 2.1) * 10 * k - 42 * (1 - he) * k;
      textSkewX = Math.sin(age * 1.4) * 0.045 * k + tear * 0.004;
      textScaleY = 1 + Math.sin(age * 2.6) * 0.028 * k;
      textRot = Math.sin(age * 1.1) * 0.012 * k;
      fxAlpha = (0.82 + 0.12 * Math.sin(age * 3)) * (0.25 + 0.75 * he);
    }
    if (id === "fxFireRain") {
      // 火焰字雨：500ms 从上方砸落 + 落地火星，火雨贯穿前景与背景
      const fireDur = Math.max(0.36, Math.min(0.72, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.45));
      const t = Math.min(1, age / fireDur), ease = 1 - (1 - t) ** 3;
      const fall = 1 - ease;
      ctx.save();
      ctx.globalAlpha *= (0.12 + 0.11 * t) * k;
      const fg = ctx.createLinearGradient(0, y + halfHeight * 0.3, 0, y + halfHeight + 150);
      fg.addColorStop(0, "rgba(255,100,20,0)"); fg.addColorStop(0.75, fill); fg.addColorStop(1, "rgba(255,50,0,0)");
      ctx.fillStyle = fg; ctx.fillRect(x - width * 0.62, y + halfHeight * 0.3, width * 1.24, halfHeight + 150);
      ctx.restore();
      for (let i = 0; i < 26; i++) {
        const px = x - width / 2 - 130 + hash(i) * (width + 260);
        const drop = (age * (0.44 + hash(i + 4) * 0.5) + hash(i + 9)) % 1;
        const py = 40 + drop * 940;
        if (Math.abs(py - y) < halfHeight * 0.85 && Math.abs(px - x) < width / 2 + 20) continue;
        const len = 18 + hash(i + 2) * 30;
        const tilt = -4 - hash(i + 12) * 8;
        ctx.save();
        ctx.globalAlpha *= 0.58 * (1 - drop) * k;
        ctx.strokeStyle = i % 3 ? fill : base; ctx.lineWidth = 2.2 + hash(i + 6) * 2.4; ctx.lineCap = "round";
        ctx.shadowColor = fill; ctx.shadowBlur = 12 * k;
        ctx.beginPath(); ctx.moveTo(px, py - len); ctx.lineTo(px + tilt, py); ctx.stroke();
        ctx.fillStyle = i % 4 === 0 ? "#fff5d0" : base;
        ctx.beginPath(); ctx.arc(px + tilt, py, 2.6 + hash(i + 7) * 2, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      const landed = Math.max(0, age - fireDur * 0.5);
      if (landed > 0 && landed < 0.42) {
        const lt = landed / 0.42, le = 1 - (1 - lt) ** 3;
        ctx.save();
        ctx.globalAlpha *= (1 - lt) * 0.8 * k;
        for (let i = 0; i < 12; i++) {
          const px = x - width / 2 + hash(i + 21) * width;
          const py = y + halfHeight + 12 - le * (36 + hash(i + 24) * 92);
          ctx.fillStyle = i % 2 ? fill : "#fff0c2";
          ctx.shadowColor = fill; ctx.shadowBlur = 10 * k;
          ctx.beginPath(); ctx.arc(px + Math.sin(lt * 8 + i) * 14, py, 2 + hash(i + 27) * 3.2, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }
      for (let i = 0; i < 10; i++) {
        const rise = (age * (0.28 + hash(i + 33) * 0.32) + hash(i + 36)) % 1;
        const px = x - width / 2 + hash(i + 31) * width + Math.sin(age * 2.4 + i) * 16;
        const py = y + halfHeight + 30 - rise * (halfHeight * 2 + 140);
        ctx.save();
        ctx.globalAlpha *= 0.36 * (1 - rise) * t * k;
        ctx.fillStyle = i % 2 ? fill : base;
        ctx.beginPath(); ctx.arc(px, py, 1.8 + hash(i + 39) * 2, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      fxDY = -210 * fall * k - 26 * fall + Math.sin(age * 2.8) * 4 * k;
      textScaleY = 1 + 0.44 * fall * k + 0.025 * Math.sin(age * 4.2) * t;
      textScaleX = 1 - 0.08 * fall * k;
      textRot = Math.sin(age * 3.2) * 0.016 * k + fall * 0.025 * Math.sin(hash(line.start + 2) * 6);
      fxAlpha = 0.15 + 0.85 * ease;
    }
    if (id === "fxInkBurst") {
      const inkDur = Math.max(0.42, Math.min(0.75, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.3));
      const t = Math.min(1, age / inkDur), ease = 1 - (1 - t) ** 3;
      for (let i = 0; i < 9; i++) {
        const th = i * 2.4 + hash(i) * 0.8, rr = ease * (120 + hash(i + 1) * 260) * k;
        ctx.save();
        ctx.globalAlpha *= 0.4 * (1 - ease) + 0.03;
        ctx.fillStyle = i % 3 ? "#1a1416" : fill;
        ctx.beginPath();
        ctx.ellipse(x + Math.cos(th) * rr * 1.6, y + Math.sin(th) * rr * 0.6, 20 + hash(i + 3) * 40 * (1 - ease * 0.5), 12 + hash(i + 5) * 24, th, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      for (let i = 1; i <= 3; i++) if (t < 1) ghost(x, y, 1 + ease * 0.12 * i, 0.22 * (1 - ease), fill, false);
      textScaleX = textScaleY = 1 + 0.38 * (1 - ease) * k;
      fxDY = (1 - ease) * 24 * k;
      textRot = (1 - ease) * 0.045 * k;
      textSkewX = (1 - ease) * 0.08 * k;
      fxAlpha = 0.15 + 0.85 * Math.min(1, age / Math.max(0.2, inkDur * 0.58));
    }
    if (id === "fxStarBarrage") {
      // 对标剪映「星光闪闪 II」700ms：八向星光带尾飞入，落点小星爆，定帧后持续闪烁
      const starDur = Math.max(0.46, Math.min(0.85, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.9));
      const t = Math.min(1, age / starDur), ease = 1 - (1 - t) ** 3;
      ctx.save();
      ctx.globalAlpha *= Math.max(0, 1 - ease) * 0.55 * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 2.5;
      for (const rr of [0.35, 0.7]) {
        ctx.beginPath(); ctx.ellipse(x, y, width * 0.25 * rr + ease * width * 0.5, halfHeight * 0.35 * rr + ease * halfHeight * 0.75, 0, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
      const src = [[0, 540], [1920, 540], [960, 0], [960, 1080], [0, 0], [1920, 0], [0, 1080], [1920, 1080]];
      src.forEach(([sx0, sy0], i) => {
        const tx = x + (hash(i) - 0.5) * width * 0.8, ty = y + (hash(i + 3) - 0.5) * halfHeight;
        const p = Math.max(0, Math.min(1, (t - i * 0.018) / 0.9));
        if (p <= 0) return;
        const pe = 1 - (1 - p) ** 3;
        const px = sx0 + (tx - sx0) * pe, py = sy0 + (ty - sy0) * pe;
        if (p < 1) {
          const pe2 = Math.max(0, pe - 0.09);
          const px2 = sx0 + (tx - sx0) * pe2, py2 = sy0 + (ty - sy0) * pe2;
          ctx.save();
          ctx.globalAlpha *= 0.7 * (1 - p * 0.3);
          ctx.strokeStyle = i % 2 ? fill : base; ctx.lineWidth = 2.5 + 2.5 * (1 - p); ctx.lineCap = "round";
          ctx.shadowColor = fill; ctx.shadowBlur = 12 * k;
          ctx.beginPath(); ctx.moveTo(px2, py2); ctx.lineTo(px, py); ctx.stroke();
          ctx.restore();
          drawSparkStar(ctx, px, py, 8 + hash(i + 7) * 9, i % 2 ? base : fill, 0.9 * (1 - p * 0.4));
        }
      });
      // 落点星爆
      const burstT = Math.max(0, Math.min(1, (age - starDur * 0.72) / Math.max(0.18, starDur * 0.45)));
      if (age >= starDur * 0.72 && burstT < 1) {
        ctx.save();
        ctx.globalAlpha *= (1 - burstT) * 0.8 * k;
        for (let i = 0; i < 12; i++) {
          const th = i * Math.PI * 2 / 12 + 0.3, rr = 26 + burstT * (90 + hash(i + 5) * 120) * k;
          drawSparkStar(ctx, x + Math.cos(th) * rr * 1.2, y + Math.sin(th) * rr * 0.7, 3.5 + (1 - burstT) * 5, i % 2 ? fill : base, 0.9 * (1 - burstT));
        }
        ctx.restore();
      }
      // 落定后的常态星光：低密度呼吸闪烁，避免每一帧全屏重绘
      if (age > starDur * 0.5) {
        for (let i = 0; i < 10; i++) {
          const th = i * 0.628 + hash(i + 2) * 0.5 + age * 0.16;
          const tw = 0.28 + 0.34 * Math.abs(Math.sin(age * (1.8 + hash(i + 4) * 1.6) + i * 1.7));
          const px = x + Math.cos(th) * (width / 2 + 26 + 26 * Math.sin(age * 0.8 + i));
          const py = y + Math.sin(th * 1.3) * (halfHeight + 16) + Math.cos(age * 1.1 + i) * 10;
          drawSparkStar(ctx, px, py, 3.6 + hash(i + 9) * 4.6, i % 3 === 0 ? "#ffffff" : i % 2 ? fill : base, tw * k);
        }
      }
      fxAlpha = 1;
    }
    if (id === "fxThunderFlash") {
      // 对标剪映「电光 II」500ms：多道闪电劈落 + 高频频闪 + 落定抖动
      const thunderDur = Math.max(0.38, Math.min(0.72, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.45));
      const flashDur = Math.max(0.12, Math.min(0.32, hitWindow * 0.62));
      const flicker = age < flashDur ? Math.max(0, 1 - age / flashDur) * (0.52 + 0.48 * Math.abs(Math.sin(age * 96 + 1.1))) : 0;
      if (flicker > 0.01) {
        ctx.save();
        ctx.globalAlpha *= 0.16 * flicker * k;
        ctx.fillStyle = "#cfd9ff"; ctx.fillRect(0, 0, 1920, 1080);
        ctx.restore();
        ghost(x, y, 1.05, 0.68 * flicker * k, base, false);
        const boltSeed = Math.floor(line.start * 5) + 3;
        for (let b = 0; b < 3; b++) {
          const startX = x + (hash(b + boltSeed) - 0.5) * width * 0.95;
          const endX = x + (hash(b + boltSeed + 4) - 0.5) * width * 0.6;
          const endY = y - halfHeight + 10 + b * 14;
          const ptsBolt = [];
          const segs = 7;
          for (let s = 0; s <= segs; s++) {
            const u = s / segs;
            const jag = s === 0 || s === segs ? 0 : (hash(b * 17 + s + Math.floor(age * 42)) - 0.5) * 72 * (1 - u * 0.45);
            ptsBolt.push([startX + (endX - startX) * u + jag, -16 + (endY + 16) * u]);
          }
          ctx.save();
          ctx.lineJoin = "round"; ctx.lineCap = "round";
          ctx.shadowColor = fill; ctx.shadowBlur = (18 + 12 * flicker) * k;
          ctx.strokeStyle = fill; ctx.lineWidth = 7 * (0.6 + 0.4 * flicker);
          ctx.beginPath(); ptsBolt.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)); ctx.stroke();
          ctx.strokeStyle = "#f4f8ff"; ctx.lineWidth = 2.6; ctx.shadowBlur = 8 * k;
          ctx.beginPath(); ptsBolt.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)); ctx.stroke();
          // 闪电分叉
          const mid = ptsBolt[4];
          ctx.lineWidth = 2.2; ctx.strokeStyle = base;
          ctx.beginPath(); ctx.moveTo(mid[0], mid[1]);
          ctx.lineTo(mid[0] - 26 - b * 8, mid[1] + 34); ctx.lineTo(mid[0] - 10, mid[1] + 62); ctx.stroke();
          ctx.restore();
        }
      }
      const sparkT = Math.max(0, age - flashDur * 0.5);
      if (sparkT > 0 && sparkT < 0.34) {
        const spk = sparkT / 0.34;
        ctx.save();
        ctx.globalAlpha *= (1 - spk) * 0.72 * k;
        for (let i = 0; i < 8; i++) {
          const px = x + (hash(i + 41) - 0.5) * width * 1.15;
          const py = y - halfHeight + hash(i + 44) * halfHeight * 2 - spk * 26 * (0.4 + hash(i + 47));
          ctx.fillStyle = i % 3 ? base : fill;
          ctx.shadowColor = fill; ctx.shadowBlur = 10 * k;
          ctx.beginPath(); ctx.arc(px, py, 1.8 + hash(i + 51) * 2.8 * (1 - spk), 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      }
      const t = Math.min(1, age / thunderDur), ease = 1 - (1 - t) ** 3;
      const h2 = (1 - Math.min(1, age / (thunderDur * 0.6))) ** 3 * k;
      fxDY = -(1 - ease) * 118 * k + Math.sin(age * 40) * (1 - ease) * 7 * k;
      textScaleY = 1 + 0.4 * (1 - ease) * k + 0.06 * h2;
      textScaleX = 1 - 0.12 * (1 - ease) * k;
      textRot = Math.sin(age * 55) * 0.045 * (1 - ease) * k + Math.sin(age * 72) * 0.006 * flicker;
      fxAlpha = age < flashDur + 0.12 ? (0.62 + 0.38 * Math.abs(Math.sin(age * 58))) : 1;
    }
    if (id === "fxTornadoColumn") {
      // 对标剪映「圆柱体滚动」700ms：气旋从底部卷起并逐渐展开成横排
      const torDur = Math.max(0.46, Math.min(0.85, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.9));
      const t = Math.min(1, age / torDur), ease = 1 - (1 - t) ** 3;
      ctx.save();
      ctx.globalAlpha *= Math.max(0, 1 - ease) * 0.5 * k;
      ctx.strokeStyle = fill; ctx.lineWidth = 3;
      for (let s = 0; s < 3; s++) {
        ctx.beginPath();
        ctx.ellipse(x, y + halfHeight * (0.55 - s * 0.12) * (1 - ease * 0.4), (width * 0.12 + ease * width * 0.46) * (1 - s * 0.16), 26 + s * 10, age * (2.4 + s), 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
      for (let i = 0; i < 22; i++) {
        const th = i * 0.68 + age * (5 + hitWindow * 3) * (0.4 + ease) + hash(i) * 0.5;
        const rise = (1 - ease) * (i / 22) * 280;
        const rr = (56 + i * 5) * (1 - ease) + ease * (width / 2 + 34) * (i % 2 ? 1 : 0.82);
        const px = x + Math.cos(th) * rr;
        const py = y + halfHeight - rise + Math.sin(th) * (18 + 10 * (1 - ease)) - ease * halfHeight * (i / 22);
        const trailPx = x + Math.cos(th - 0.25) * rr * 1.02, trailPy = y + halfHeight - rise + Math.sin(th - 0.25) * 20 - ease * halfHeight * (i / 22);
        ctx.save();
        ctx.globalAlpha *= (0.72 * (1 - ease) + 0.12) * k;
        ctx.strokeStyle = i % 2 ? fill : base; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(trailPx, trailPy); ctx.lineTo(px, py); ctx.stroke();
        ctx.fillStyle = i % 3 === 0 ? "#fff2c8" : i % 2 ? fill : base;
        ctx.shadowColor = fill; ctx.shadowBlur = 8 * k;
        ctx.beginPath(); ctx.arc(px, py, 2.8 + hash(i + 2) * 3.4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      textScaleX = 0.2 + 0.8 * ease;
      textScaleY = 1 + (1 - ease) * 0.18 * k;
      fxDY = (1 - ease) * 35 * k;
      textRot = Math.sin(age * 8) * (1 - ease) * 0.04 * k;
      fxAlpha = 0.3 + 0.7 * ease;
    }
    if (fxAlpha < 1) ctx.globalAlpha *= fxAlpha;
    if (fxDX || fxDY) ctx.translate(fxDX, fxDY);
    if (textScaleX !== 1 || textScaleY !== 1 || textRot || textSkewX) {
      ctx.translate(x, y);
      if (textRot) ctx.rotate(textRot);
      if (textSkewX) ctx.transform(1, 0, textSkewX, 1, 0, 0);
      ctx.scale(textScaleX, textScaleY);
      ctx.translate(-x, -y);
    }
    if (id === "stageImpact") {
      ctx.translate(x, y);
      ctx.scale(1 + hit * 0.055, 1 + hit * 0.055);
      ctx.translate(-x, -y);
    }
    if (id === "stagePoster") {
      ctx.translate(x, y);
      ctx.rotate(-0.035 * a);
      ctx.translate(-x, -y);
    }
    ctx.strokeStyle = style.outline;
    ctx.lineWidth = style.outlineWidth * 2;
    if (style.shadow) {
      ctx.shadowColor = "#000000";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 3;
    }
    let sweepFill = fill;
    if (id === "fxMercury") {
      const sp = ((age * 0.55) % 1 + 1) % 1;
      const gx = x - width / 2 - width * 0.55 + width * 1.1 * sp;
      const g = ctx.createLinearGradient(gx - width * 0.45, y - fitted, gx + width * 0.45, y + fitted);
      g.addColorStop(0, "#6f8799"); g.addColorStop(0.28, fill); g.addColorStop(0.5, "#ffffff"); g.addColorStop(0.72, fill); g.addColorStop(1, "#8da6ba");
      sweepFill = g;
    } else if (id === "fxMetroRun" && !style.gradient) {
      const p = ((age * 0.42) % 1 + 1) % 1;
      const gx = x - width / 2 + width * p;
      const g = ctx.createLinearGradient(gx - width * 0.4, 0, gx + width * 0.4, 0);
      g.addColorStop(0, base); g.addColorStop(0.42, fill); g.addColorStop(0.5, "#ffffff"); g.addColorStop(0.58, fill); g.addColorStop(1, base);
      sweepFill = g;
    } else if (id === "fxInkBurst" && !style.gradient) {
      const g = ctx.createLinearGradient(x - width / 2, y - fitted, x + width / 2, y + fitted);
      g.addColorStop(0, "#201014"); g.addColorStop(0.45, fill); g.addColorStop(0.7, "#7a1f2b"); g.addColorStop(1, "#3a0f16");
      sweepFill = g;
    } else if (id === "fxNeonMarquee" && !style.gradient) {
      const p = ((age * 0.5) % 1 + 1) % 1, gx = x - width / 2 + width * p;
      const g = ctx.createLinearGradient(gx - width * 0.35, 0, gx + width * 0.35, 0);
      g.addColorStop(0, base); g.addColorStop(0.45, fill); g.addColorStop(0.5, "#ffffff"); g.addColorStop(0.55, fill); g.addColorStop(1, base);
      sweepFill = g;
    } else if (id === "fxFireRain" && !style.gradient) {
      const g = ctx.createLinearGradient(0, y - fitted, 0, y + fitted);
      g.addColorStop(0, "#fff3c4"); g.addColorStop(0.45, fill); g.addColorStop(1, "#d92a0a");
      sweepFill = g;
    } else if (style.gradient) {
      sweepFill = ctx.createLinearGradient(x - width / 2, y + fitted, x + width / 2, y - fitted);
      style.gradientColors.forEach((c, i) => sweepFill.addColorStop(i / 2, c));
    } else if (id === "stageChrome" || id === "stageGold") {
      const drift = id === "stageChrome" ? Math.sin(age * 0.75 * (0.4 + 0.6 * a)) * 70 : Math.sin(phase) * 45;
      sweepFill = ctx.createLinearGradient(x, y - fitted * 0.5, x + drift, y + fitted * 0.5);
      [[0, base], [0.3, fill], [0.48, base], [0.55, fill], [1, base]].forEach(([stop, color]) => sweepFill.addColorStop(stop, color));
    }
    const boxes = [];
    const draw = (text, tx, ty, color, outline = true) => {
      ctx.fillStyle = color;
      if (outline && style.outlineWidth) ctx.strokeText(text, tx, ty);
      ctx.fillText(text, tx, ty);
    };
    const emCfg = style.emphasis && style.emphasis.enabled ? style.emphasis : null;
    const emRanges = [];
    if (emCfg && emCfg.words) {
      const words = String(emCfg.words).split(/[\s,，、;；|]+/).map(w => [...w.trim()].map(c => c.toLowerCase())).filter(w => w.length);
      const chars = [...line.text].map(c => c.toLowerCase());
      const hits = [];
      for (const w of words) for (let i = 0; i + w.length <= chars.length; i++) {
        let ok = true;
        for (let k = 0; k < w.length; k++) if (chars[i + k] !== w[k]) { ok = false; break; }
        if (ok) hits.push({ start: i, end: i + w.length, len: w.length });
      }
      hits.sort((a, b) => a.start - b.start || b.len - a.len);
      let lastEnd = 0;
      for (const h of hits) {
        if (h.start < lastEnd) continue;
        emRanges.push({ start: h.start, end: h.end, color: emCfg.color, scale: emCfg.scale, box: emCfg.box });
        lastEnd = h.end;
      }
    }
    const emAt = (abs) => {
      for (const r of emRanges) if (abs >= r.start && abs < r.end) return r;
      return null;
    };
    const staggerOn = Number(style.staggerMs) > 0;
    const perCharMode = !!(staggerOn || emRanges.length);
    let perCharActive = perCharMode;
    if (staggerOn && !emRanges.length) {
      const countAll = [...line.text].length;
      const spanSec = Math.min(0.48, (Number(style.staggerMs) || 0) / 1000 * Math.max(0, countAll - 1));
      const durSec = Math.max(0.05, Number(style.fadeIn) || 0.3);
      if (age >= durSec + spanSec + 0.05) perCharActive = false;
    }
    const readableOn = (hex) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
      if (!m) return "#101010";
      const r = parseInt(m[1].slice(0, 2), 16) / 255, g = parseInt(m[1].slice(2, 4), 16) / 255, b = parseInt(m[1].slice(4, 6), 16) / 255;
      return (0.2126 * r + 0.7152 * g + 0.0722 * b) > 0.58 ? "#101010" : "#ffffff";
    };
    const charEnterFx = (name, p) => {
      const e = 1 - (1 - Math.max(0, Math.min(1, p))) ** 3;
      const out = { alpha: e, dx: 0, dy: 0, sx: 1, sy: 1, angle: 0 };
      if (name === "none") out.alpha = 1;
      else if (name === "fade") out.alpha = e;
      else if (name === "rise") { out.alpha = e; out.dy = (1 - e) * 0.35; }
      else if (name === "fall") { out.alpha = e; out.dy = -(1 - e) * 0.35; }
      else if (name === "left") { out.alpha = e; out.dx = -(1 - e) * 0.8; }
      else if (name === "right") { out.alpha = e; out.dx = (1 - e) * 0.8; }
      else if (name === "zoom") { out.alpha = e; out.sx = out.sy = 1 - 0.25 * (1 - e); }
      else if (name === "settle") { out.alpha = e; out.sx = out.sy = 1 + 0.3 * (1 - e); }
      else if (name === "pop") { out.alpha = Math.min(1, p * 3); out.sx = out.sy = 1 + 0.28 * (1 - e); }
      else if (name === "breathe") { out.alpha = e; out.sx = out.sy = 1 - 0.1 * (1 - e); }
      else if (name === "tilt-left") { out.alpha = e; out.angle = -(1 - e) * 0.14; }
      else if (name === "tilt-right") { out.alpha = e; out.angle = (1 - e) * 0.14; }
      else if (name === "wipe") { out.alpha = e; out.sx = Math.max(0.04, e); }
      else if (name === "flip-x") { out.alpha = e; out.sy = 1 - 0.7 * (1 - e); }
      else if (name === "swing") { out.alpha = e; out.dx = Math.sin((1 - e) * Math.PI * 2) * 0.25; out.angle = Math.sin((1 - e) * Math.PI * 2) * 0.06; }
      return out;
    };
    const drawRowPerChar = (row, ty, before, rw) => {
      const chars = [...row];
      const widths = chars.map(ch => ctx.measureText(ch).width);
      let cursor = x - rw / 2;
      const items = chars.map((ch, ci) => {
        const abs = before + ci, em = emAt(abs), sc = em ? em.scale : 1;
        const item = { ch, cw: widths[ci], abs, em, sc, x: cursor };
        cursor += widths[ci] * sc;
        return item;
      });
      const shift = (cursor - (x - rw / 2) - rw) / 2;
      if (Math.abs(shift) > 0.01) for (const it of items) it.x -= shift;
      const count = Math.max(1, [...line.text].length);
      const span = Math.min(0.48, (Number(style.staggerMs) || 0) / 1000 * Math.max(0, count - 1));
      const step = count > 1 ? span / (count - 1) : 0;
      const dur = Math.max(0.05, Number(style.fadeIn) || 0.3);
      for (const it of items) {
        let p = 1;
        if (staggerOn) {
          const delay = style.charRandom
            ? hash((it.abs + 1) * 12.9898 + (it.ch.codePointAt(0) || 65) * 0.317) * span
            : Math.min(count - 1, it.abs) * step;
          p = Math.max(0, Math.min(1, (age - delay) / dur));
        }
        const ctr = charEnterFx(style.enterEffect || "fade", p);
        if (ctr.alpha <= 0.001) continue;
        const cx = it.x + it.cw * it.sc / 2 + ctr.dx * fitted;
        const cy = ty + ctr.dy * fitted;
        const emColor = it.em ? (it.em.box ? readableOn(it.em.color) : it.em.color) : null;
        ctx.save();
        ctx.globalAlpha *= ctr.alpha;
        ctx.translate(cx, cy);
        if (ctr.angle) ctx.rotate(ctr.angle);
        ctx.scale(ctr.sx * it.sc, ctr.sy * it.sc);
        ctx.font = `700 ${fitted}px "${font}"`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const paintChar = (color, outline = true) => {
          ctx.fillStyle = color;
          if (outline && style.outlineWidth) { ctx.strokeStyle = style.outline; ctx.lineWidth = style.outlineWidth * 2; ctx.strokeText(it.ch, -it.cw / 2, 0); }
          ctx.fillText(it.ch, -it.cw / 2, 0);
        };
        if (it.em && it.em.box) {
          ctx.fillStyle = it.em.color;
          ctx.fillRect(-it.cw / 2 - fitted * 0.06, -fitted * 0.56, it.cw + fitted * 0.12, fitted * 1.12);
        }
        if (emColor) paintChar(emColor, true);
        else {
          paintChar(base, true);
          if (style.sweep) {
            const gp = glyphProgress(line, time, style.sweepMode, it.abs);
            if (gp > 0) {
              ctx.save();
              ctx.beginPath();
              ctx.rect(-it.cw / 2, -fitted, it.cw * gp + 0.5, fitted * 2);
              ctx.clip();
              paintChar(sweepFill, false);
              ctx.restore();
            }
          }
        }
        ctx.restore();
        boxes.push({ x: cx - it.cw * it.sc / 2, y: ty - fitted / 2, width: it.cw * it.sc, height: fitted, text: it.ch });
      }
    };
    if (vertical) {
      const split = Math.ceil(glyphs.length / 2), step = Math.min(style.size * 1.8, 720 / split);
      ctx.font = `700 ${step}px "${font}"`;
      const centerY = Math.max(120 + step * split / 2, Math.min(960 - step * split / 2, y));
      glyphs.forEach((g, i) => {
        const tx = x + (i < split ? 1 : -1) * step * 0.8, ty = centerY - (split - 1) * step / 2 + i % split * step;
        draw(g, tx, ty, base);
        const gp = glyphProgress(line, time, style.sweepMode, i);
        if (style.sweep && gp > 0) {
          ctx.save();
          ctx.shadowColor = "transparent";
          styleCore.paintSweep(ctx, { from: ty - step / 2, to: ty + step / 2, p: gp, low: tx - step / 2, high: tx + step / 2, fill: sweepFill, base, vertical: true }, () => draw(g, tx, ty, ctx.fillStyle, false));
          ctx.restore();
        }
        boxes.push({ x: tx - step / 2, y: ty - step / 2, width: step, height: step, text: g });
      });
    } else {
      const foreground = (perCharActive || id === "fxHeatWave" || id === "fxParticleAssemble" || id === "fxStarBarrage" || id === "fxTornadoColumn") ? null : foregroundRows(ctx, rows, font, fitted, style);
      let before = 0;
      let revealClipW = null;
      if (id === "fxLaserEtch") {
        const rt = Math.min(1, age / 0.7), re = 1 - (1 - rt) ** 2;
        revealClipW = x - width / 2 - 24 + (width + 48) * re;
      }
      ctx.save();
      if (revealClipW != null) { ctx.beginPath(); ctx.rect(0, 0, Math.max(0, revealClipW), 1080); ctx.clip(); }
      rows.forEach((row, index) => {
        const ty = y + (index - (rows.length - 1) / 2) * fitted * 1.15, rw = ctx.measureText(row).width;
        if (id === "fxHeatWave") {
          const heatDur = Math.max(0.34, Math.min(0.72, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.4));
          const heatT = Math.min(1, age / heatDur), heatBoost = 1 + (1 - (1 - heatT) ** 3) * 0.9;
          const chars = [...row];
          let cx0 = x - rw / 2;
          ctx.save();
          ctx.textAlign = "left";
          ctx.font = `700 ${fitted}px "${font}"`;
          chars.forEach((ch, ci) => {
            const cw = ctx.measureText(ch).width;
            const abs = before + ci;
            const wave = Math.sin(age * (4.4 - (heatBoost - 1) * 1.2) + abs * 0.85) * (10 + 8 * (heatBoost - 1)) * k;
            const rot = Math.cos(age * 3.8 + abs * 0.65) * 0.065 * k + Math.sin(abs * 1.3 + age * 2) * 0.025 * (heatBoost - 1) * k;
            const jitterY = (hash(abs + 3) - 0.5) * 36 * (heatBoost - 1) * k;
            ctx.save();
            ctx.translate(cx0 + cw / 2, ty + wave + jitterY);
            ctx.rotate(rot);
            ctx.fillStyle = sweepFill;
            if (style.outlineWidth) { ctx.strokeStyle = style.outline; ctx.lineWidth = style.outlineWidth * 2; ctx.strokeText(ch, -cw / 2, 0); }
            ctx.fillText(ch, -cw / 2, 0);
            ctx.restore();
            cx0 += cw;
          });
          ctx.restore();
          boxes.push({ x: x - rw / 2, y: ty - fitted / 2, width: rw, height: fitted, text: row });
          before += [...row].length;
          return;
        }
        if (id === "fxParticleAssemble") {
          const assembleDur = Math.max(0.36, Math.min(0.8, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.45));
          const chars = [...row]; let cx0 = x - rw / 2;
          ctx.save(); ctx.textAlign = "left"; ctx.font = `700 ${fitted}px "${font}"`;
          chars.forEach((ch, ci) => {
            const cw = ctx.measureText(ch).width;
            const abs = before + ci;
            const delay = Math.min(0.16, abs * 0.012);
            const pt = Math.max(0, Math.min(1, (age - delay) / Math.max(0.2, assembleDur - 0.16)));
            const pe = 1 - (1 - pt) ** 4, dist = 1 - pe;
            const h1 = hash(abs * 7.3), h2 = hash(abs * 11.7 + 3), swirl = dist * (1.5 + h1 * 1.3);
            const ox = ((h1 - 0.5) * 560 - Math.sin(swirl) * 220) * dist * k;
            const oy = ((h2 - 0.5) * 280 + Math.cos(swirl) * 120) * dist * k;
            const rot = (h1 - 0.5) * 1.5 * dist, sc = 0.5 + 0.5 * pe + 0.08 * Math.sin(Math.min(1, pe) * Math.PI);
            ctx.save(); ctx.translate(cx0 + cw / 2 + ox, ty + oy); ctx.rotate(rot); ctx.scale(sc, sc);
            ctx.globalAlpha *= Math.min(1, pe * 1.3 + 0.02); ctx.fillStyle = sweepFill;
            if (dist > 0.02) { ctx.shadowColor = fill; ctx.shadowBlur = 12 * dist * k; }
            if (style.outlineWidth) { ctx.strokeStyle = style.outline; ctx.lineWidth = style.outlineWidth * 2; ctx.strokeText(ch, -cw / 2, 0); }
            ctx.fillText(ch, -cw / 2, 0); ctx.restore();
            cx0 += cw;
          });
          ctx.restore();
          boxes.push({ x: x - rw / 2, y: ty - fitted / 2, width: rw, height: fitted, text: row });
          before += [...row].length;
          return;
        }
        if (id === "fxStarBarrage") {
          const starDur = Math.max(0.46, Math.min(0.85, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.9));
          const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-0.72, -0.7], [0.72, -0.7], [-0.72, 0.7], [0.72, 0.7]];
          const chars = [...row]; let cx0 = x - rw / 2;
          ctx.save(); ctx.textAlign = "left"; ctx.font = `700 ${fitted}px "${font}"`;
          chars.forEach((ch, ci) => {
            const cw = ctx.measureText(ch).width;
            const abs = before + ci;
            const delay = Math.min(0.14, abs * 0.011);
            const pt = Math.max(0, Math.min(1, (age - delay) / Math.max(0.24, starDur - 0.14)));
            const se = 1 - (1 - pt) ** 3, dist = 1 - se;
            const dir = dirs[abs % dirs.length];
            const ox = dir[0] * (820 + hash(abs + 11) * 280) * dist * k;
            const oy = dir[1] * (520 + hash(abs + 5) * 200) * dist * k;
            const rot = (hash(abs + 9) - 0.5) * 1.9 * dist + Math.sin(age * 1.8 + abs) * 0.03 * (1 - dist);
            const sc = 1 - 0.22 * dist + 0.1 * Math.sin(Math.min(1, se) * Math.PI);
            ctx.save(); ctx.translate(cx0 + cw / 2 + ox, ty + oy); ctx.rotate(rot); ctx.scale(sc, sc);
            ctx.globalAlpha *= Math.min(1, se * 1.35 + 0.03); ctx.fillStyle = sweepFill;
            if (dist > 0.02) { ctx.shadowColor = fill; ctx.shadowBlur = 14 * dist * k; }
            if (style.outlineWidth) { ctx.strokeStyle = style.outline; ctx.lineWidth = style.outlineWidth * 2; ctx.strokeText(ch, -cw / 2, 0); }
            ctx.fillText(ch, -cw / 2, 0); ctx.restore();
            cx0 += cw;
          });
          ctx.restore();
          boxes.push({ x: x - rw / 2, y: ty - fitted / 2, width: rw, height: fitted, text: row });
          before += [...row].length;
          return;
        }
        if (id === "fxTornadoColumn") {
          const torDur = Math.max(0.46, Math.min(0.85, Math.max(0.08, Number(style.windowMs) / 1000 || 0.35) * 1.9));
          const chars = [...row]; let cx0 = x - rw / 2;
          ctx.save(); ctx.textAlign = "left"; ctx.font = `700 ${fitted}px "${font}"`;
          chars.forEach((ch, ci) => {
            const cw = ctx.measureText(ch).width;
            const abs = before + ci;
            const delay = Math.min(0.14, abs * 0.012);
            const pt = Math.max(0, Math.min(1, (age - delay) / Math.max(0.26, torDur - 0.14)));
            const te = 1 - (1 - pt) ** 3, dist = 1 - te;
            const phase = abs * 0.55;
            const ox = Math.sin(age * 6 + phase) * 82 * dist * k + Math.sin(phase) * 28 * dist;
            const oy = (150 + (ci % 5) * 34) * dist * k + Math.cos(age * 5 + phase) * 42 * dist * k;
            const rot = Math.sin(age * 5.5 + phase) * 1.45 * dist;
            const sc = 0.5 + 0.5 * te + 0.08 * Math.sin(Math.min(1, te) * Math.PI);
            ctx.save(); ctx.translate(cx0 + cw / 2 + ox, ty + oy); ctx.rotate(rot); ctx.scale(sc, sc);
            ctx.globalAlpha *= Math.min(1, te * 1.18 + 0.06); ctx.fillStyle = sweepFill;
            if (dist > 0.02) { ctx.shadowColor = fill; ctx.shadowBlur = 12 * dist * k; }
            if (style.outlineWidth) { ctx.strokeStyle = style.outline; ctx.lineWidth = style.outlineWidth * 2; ctx.strokeText(ch, -cw / 2, 0); }
            ctx.fillText(ch, -cw / 2, 0); ctx.restore();
            cx0 += cw;
          });
          ctx.restore();
          boxes.push({ x: x - rw / 2, y: ty - fitted / 2, width: rw, height: fitted, text: row });
          before += [...row].length;
          return;
        }
        if (foreground) {
          ctx.save();
          ctx.shadowColor = "transparent";
          const image = foreground[index];
          ctx.drawImage(image, x - image.width / 2, ty - image.height / 2);
          ctx.restore();
        } else if (perCharActive) {
          ctx.font = `700 ${fitted}px "${font}"`;
          drawRowPerChar(row, ty, before, rw);
        } else draw(row, x, ty, base);
        if (!perCharActive && style.sweep) for (const span of sweepSpans(ctx, line, time, style.sweepMode, row, before)) {
          ctx.save();
          ctx.shadowColor = "transparent";
          paintSpan(ctx, span, x - rw / 2, ty - fitted, ty + fitted, sweepFill, base, () => draw(row, x, ty, ctx.fillStyle, false));
          ctx.restore();
        }
        boxes.push({ x: x - rw / 2, y: ty - fitted / 2, width: rw, height: fitted, text: row });
        before += [...row].length;
      });
      ctx.restore();
    }
    ctx.restore();
    return boxes;
  }
  function windows(lines, input, settings) {
    return styleCore.windows(lines, styleCore.apply({ ...input, ...defaults(settings.effect) }, settings));
  }
  return { presets, curated, defaults, phrase, windows, progress, glyphProgress, sweepSpans, paint };
});

/* ===== live-effects.js ===== */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./live-style"), require("./live-templates"));
  else root.FanyuLiveEffects = factory(root.FanyuLiveStyle, root.FanyuLiveTemplates);
})(typeof globalThis !== "undefined" ? globalThis : this, function(liveStyle, templates) {
  "use strict";
  const presets = [
    ["standard", "标准双行", "简洁"],
    ["fade", "柔和淡入", "简洁"],
    ["rise", "向上浮入", "动感"],
    ["drop", "向下落入", "动感"],
    ["left", "从左滑入", "动感"],
    ["right", "从右滑入", "动感"],
    ["pop", "弹性放大", "动感"],
    ["focus", "聚焦入场", "简洁"],
    ["breathe", "轻柔呼吸", "简洁"],
    ["float", "轻盈浮动", "简洁"],
    ["sway", "轻微摇摆", "动感"],
    ["echo", "文字拖影", "动感"],
    ["cyan", "青色霓虹", "霓虹"],
    ["pink", "粉色辉光", "霓虹"],
    ["gold", "金色光晕", "霓虹"],
    ["rgb", "RGB错位", "霓虹"],
    ["zoomOut", "近景收拢", "动感"],
    ["tilt", "倾斜归正", "动感"],
    ["bounce", "轻弹入场", "动感"],
    ["orbit", "弧线浮动", "动感"],
    ["drift", "横向轻移", "简洁"],
    ["reveal", "横向展开", "简洁"],
    ["wipe", "擦亮", "简洁"],
    ["settle", "归位", "动感"],
    ["ripple", "涟漪波纹", "入场"],
    ["glitch", "数字故障", "入场"],
    ["assemble", "分解聚合", "入场"],
    ["slice", "切片入场", "入场"],
    ["typewriter", "打字", "入场"],
    ["scaleIn", "伸缩", "入场"],
    ["burst", "爆散", "出场"],
    ["collapse", "崩落", "出场"],
    ["fog", "雾散", "出场"],
    ["blurOut", "模糊退场", "出场"],
    ["shrink", "收缩", "出场"],
    ["jitter", "抖动", "停留"],
    ["wave", "波浪", "停留"],
    ["flicker", "闪动", "停留"],
    ["violet", "紫电光晕", "霓虹"],
    ["mint", "薄荷微光", "霓虹"]
  ].map(([id, name, group]) => ({ id, name, group })).concat(templates.presets);
  function settings(value = {}) {
    const src = value && typeof value === "object" ? value : {};
    const result = {
      effect: presets.some((p) => p.id === src.effect) ? src.effect : "standard",
      intensity: Number.isFinite(Number(src.intensity)) ? Math.min(1, Math.max(0, Number(src.intensity))) : 0.5,
      lyricScript: src.lyricScript === "traditional" ? "traditional" : "simplified"
    };
    if (src.style) result.style = liveStyle.normalize(src.style);
    if (src.standardStyle) result.standardStyle = liveStyle.normalize(src.standardStyle);
    return result;
  }
  function selectEffect(value, effect) {
    const before = settings(value), next = settings({ ...before, effect });
    if (before.effect === "standard") next.standardStyle = liveStyle.normalize(before.style);
    next.style = next.effect === "standard" ? liveStyle.normalize(next.standardStyle) : liveStyle.normalize({ ...before.style, ...templates.defaults(next.effect), gradient: false });
    return next;
  }
  function motion(value, time, start) {
    const { effect, intensity: a } = settings(value);
    const age = Math.max(0, time - start), enter = Math.min(1, age / 0.4), rest = (1 - enter) ** 3;
    const m = { x: 0, y: 0, scale: 1, angle: 0, alpha: 1, blur: 0, glow: "", glowSize: 0, echo: 0, rgb: 0, reveal: 1 };
    if (effect === "fade") m.alpha = 1 - rest * a;
    if (effect === "rise") m.y = 70 * rest * a;
    if (effect === "drop") m.y = -70 * rest * a;
    if (effect === "left") m.x = -110 * rest * a;
    if (effect === "right") m.x = 110 * rest * a;
    if (effect === "pop") m.scale = 1 + Math.sin(enter * Math.PI) * rest * 0.35 * a;
    if (effect === "focus") {
      m.scale = 1 - 0.15 * rest * a;
      m.blur = 8 * rest * a;
    }
    if (effect === "breathe") m.scale = 1 + Math.sin(age * 2) * 0.012 * a;
    if (effect === "float") m.y = Math.sin(age * 2) * 12 * a;
    if (effect === "sway") m.angle = Math.sin(age * 2.5) * 0.012 * a;
    if (effect === "echo") m.echo = a * (8 + 5 * Math.sin(age * 3));
    if (["cyan", "pink", "gold"].includes(effect)) {
      m.glow = { cyan: "#24dcff", pink: "#ff46c6", gold: "#ffc64d" }[effect];
      m.glowSize = a * (14 + 4 * Math.sin(age * 2));
    }
    if (effect === "rgb") m.rgb = a * (3 + 2 * Math.sin(age * 5));
    if (effect === "zoomOut") m.scale = 1 + 0.18 * rest * a;
    if (effect === "tilt") {
      m.angle = -0.1 * rest * a;
      m.y = 28 * rest * a;
    }
    if (effect === "bounce") m.y = -Math.abs(Math.sin(enter * Math.PI * 2)) * rest * 60 * a;
    if (effect === "orbit") {
      m.x = Math.sin(age * 1.8) * 12 * a;
      m.y = Math.cos(age * 1.8) * 7 * a;
    }
    if (effect === "drift") m.x = Math.sin(age * 1.2) * 18 * a;
    if (effect === "reveal") m.reveal = 1 - rest * a;
    if (effect === "wipe") {
      m.reveal = 1 - rest * a;
      m.alpha = 1 - rest * 0.2 * a;
    }
    if (effect === "settle") {
      m.scale = 1 + rest * a * 0.12;
      m.alpha = 1 - rest * 0.6 * a;
    }
    if (effect === "ripple") {
      const r = Math.sin(enter * Math.PI);
      m.scale = 1 + (1 - enter) * 0.18 * a;
      m.alpha = Math.min(1, enter * 1.4);
    }
    if (effect === "glitch") {
      const g = 1 - enter;
      m.x = (Math.sin(age * 77) * 10 + Math.cos(age * 131) * 7) * g * a;
      m.alpha = 1 - g * 0.4;
    }
    if (effect === "assemble") {
      m.blur = rest * 3 * a;
      m.alpha = 1 - rest * 0.5;
    }
    if (effect === "slice") {
      m.reveal = 1 - rest * a;
      m.x = (1 - enter) * 40 * a;
    }
    if (effect === "typewriter") {
      m.reveal = Math.min(1, enter * 1.6);
    }
    if (effect === "scaleIn") {
      m.scale = 0.7 + 0.3 * enter;
      m.alpha = enter;
    }
    if (effect === "burst") {
      const e2 = Math.max(0, 1 - enter);
      m.x = Math.sin(1) * 60 * e2 * a;
      m.y = Math.cos(1) * 40 * e2 * a;
      m.alpha = 1 - (1 - enter);
    }
    if (effect === "collapse") {
      m.y = -(1 - enter) * 50 * a;
      m.scale = 1 - (1 - enter) * 0.25 * a;
      m.alpha = Math.max(0, enter);
    }
    if (effect === "fog") {
      m.blur = (1 - enter) * 8 * a;
      m.alpha = enter;
    }
    if (effect === "blurOut") {
      m.blur = (1 - enter) * 6 * a;
      m.alpha = enter * 0.9;
    }
    if (effect === "shrink") {
      m.scale = 0.6 + 0.4 * enter;
      m.alpha = enter;
    }
    if (effect === "jitter") {
      const j = Math.sin(age * 23) * 1.6 * a;
      m.x = j;
      m.y = Math.cos(age * 19) * 1.2 * a;
    }
    if (effect === "wave") {
      m.y = Math.sin(age * 3.2) * 6 * a;
    }
    if (effect === "flicker") {
      m.alpha = 0.85 + 0.15 * Math.sin(age * 31);
    }
    if (effect === "violet" || effect === "mint") {
      m.glow = effect === "violet" ? "#aa70ff" : "#60ffd2";
      m.glowSize = a * (12 + 5 * Math.sin(age * 2.2));
    }
    return m;
  }
  const buffers = /* @__PURE__ */ new WeakMap();
  function paintFrame(canvas, lines, style, time, value, renderer, displayWindows) {
    var _a;
    const s = settings(value);
    if (s.effect && s.effect.indexOf("club_") === 0 && templates.presets.some((p) => p.id === s.effect)) {
      return templates.paint(canvas, lines, style, time, s, displayWindows);
    }
    if (liveStyle.needsWrap(lines, style)) return renderer.paint(canvas, lines, style, time, displayWindows);
    if (templates.presets.some((p) => p.id === s.effect)) return templates.paint(canvas, lines, style, time, s, displayWindows);
    if (s.effect === "standard" || s.intensity === 0) return renderer.paint(canvas, lines, style, time, displayWindows);
    let buffer = buffers.get(canvas);
    if (!buffer) {
      buffer = document.createElement("canvas");
      buffer.width = 1920;
      buffer.height = 1080;
      buffers.set(canvas, buffer);
    }
    const boxes = renderer.paint(buffer, lines, style, time, displayWindows), ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, 1920, 1080);
    canvas.setAttribute("aria-label", buffer.getAttribute("aria-label"));
    if (!boxes.length) return boxes;
    const active = lines.find((line) => time >= line.start && time < line.end);
    const m = motion(s, time, (_a = active == null ? void 0 : active.start) != null ? _a : time);
    const left = Math.min(...boxes.map((b) => b.x)), right = Math.max(...boxes.map((b) => b.x + b.width));
    const top = Math.min(...boxes.map((b) => b.y)), bottom = Math.max(...boxes.map((b) => b.y + b.height));
    const cx = (left + right) / 2, cy = (top + bottom) / 2;
    ctx.save();
    ctx.translate(cx + m.x, cy + m.y);
    ctx.rotate(m.angle);
    ctx.scale(m.scale, m.scale);
    ctx.translate(-cx, -cy);
    if (m.reveal < 1) {
      ctx.beginPath();
      ctx.rect(left - 20, top - 30, (right - left + 40) * m.reveal, bottom - top + 60);
      ctx.clip();
    }
    ctx.globalAlpha = m.alpha;
    ctx.filter = m.blur ? `blur(${m.blur}px)` : "none";
    if (m.glow) {
      ctx.shadowColor = m.glow;
      ctx.shadowBlur = m.glowSize;
    }
    if (m.echo) {
      ctx.globalAlpha = 0.18;
      ctx.drawImage(buffer, -m.echo, 0);
      ctx.drawImage(buffer, m.echo, 0);
      ctx.globalAlpha = m.alpha;
    }
    if (m.rgb) {
      ctx.globalAlpha = 0.3;
      ctx.filter = "sepia(1) saturate(8) hue-rotate(130deg)";
      ctx.drawImage(buffer, -m.rgb, 0);
      ctx.filter = "sepia(1) saturate(8) hue-rotate(300deg)";
      ctx.drawImage(buffer, m.rgb, 0);
      ctx.filter = "none";
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(buffer, 0, 0);
    ctx.restore();
    return boxes;
  }
  const exclusionBuffers = new WeakMap();
  function paint(canvas, lines, style, time, value, renderer, displayWindows) {
    const doc = canvas.ownerDocument;
    const shared = doc && ['lyrics', 'client202DemoCanvas'].includes(canvas.id);
    let buffer, sample, ctx, originals;
    if (shared) { canvas.fanyuLyricBounds = []; canvas.fanyuMeasureLyricBounds = null; }
    const needPhotoExclusion = shared && doc.body && doc.body.dataset && doc.body.dataset.photoOverlay === 'true';
    if (needPhotoExclusion && doc.createElement && canvas.getContext) {
      buffer = exclusionBuffers.get(canvas);
      if (!buffer) { buffer = doc.createElement('canvas'); buffer.width = 240; buffer.height = 135; exclusionBuffers.set(canvas, buffer); }
      sample = buffer.getContext('2d'); sample.clearRect(0, 0, 240, 135);
      ctx = canvas.getContext('2d'); originals = [];
      // Copy only text and glyph textures; full-screen effect decorations must not displace photos.
      for (const name of ['fillText', 'strokeText', 'drawImage']) {
        const original = ctx[name], own = Object.prototype.hasOwnProperty.call(ctx, name);
        originals.push({ name, original, own });
        ctx[name] = function (...args) {
          const result = original.apply(this, args), transform = this.getTransform();
          sample.save(); sample.setTransform(transform.a / 8, transform.b / 8, transform.c / 8, transform.d / 8, transform.e / 8, transform.f / 8);
          for (const key of ['font', 'textAlign', 'textBaseline', 'direction', 'lineWidth', 'lineJoin', 'miterLimit', 'globalAlpha', 'shadowColor']) sample[key] = this[key];
          for (const key of ['shadowBlur', 'shadowOffsetX', 'shadowOffsetY']) sample[key] = this[key] / 8;
          sample.filter = typeof this.filter === 'string' ? this.filter.replace(/(-?[\d.]+)px/g, (_, length) => Number(length) / 8 + 'px') : 'none';
          sample.fillStyle = sample.strokeStyle = '#fff'; sample[name](...args); sample.restore();
          return result;
        };
      }
    }
    let boxes;
    try { boxes = paintFrame(canvas, lines, style, time, value, renderer, displayWindows); }
    finally { if (originals) for (const { name, original, own } of originals) { if (own) ctx[name] = original; else delete ctx[name]; } }
    if (shared) {
      const bounds = boxes.map(box => ({ x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 }));
      let measured = false;
      // Read alpha only when a photo needs it, including the first frame after photos are enabled.
      canvas.fanyuMeasureLyricBounds = function () {
       if (sample && !measured) {
        measured = true;
        const pixels = sample.getImageData(0, 0, 240, 135).data;
        let left = 240, top = 135, right = -1, bottom = -1;
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) {
          const pixel = (i - 3) / 4, x = pixel % 240, y = Math.floor(pixel / 240);
          left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
        if (right >= left) bounds.push({ x: left * 8 - 16, y: top * 8 - 16, width: (right - left + 5) * 8, height: (bottom - top + 5) * 8 });
       }
       return bounds;
      };
      if (doc.body.dataset.photoOverlay === 'true') {
        const nowMs = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        if (!canvas._fanyuLastBounds || canvas._fanyuLastBoxCount !== boxes.length || nowMs - (canvas._fanyuLastBoundsAt || 0) >= 250) {
          canvas._fanyuLastBounds = canvas.fanyuMeasureLyricBounds();
          canvas._fanyuLastBoundsAt = nowMs;
          canvas._fanyuLastBoxCount = boxes.length;
        }
        canvas.fanyuLyricBounds = canvas._fanyuLastBounds;
      } else {
        canvas.fanyuLyricBounds = bounds;
      }
      doc.dispatchEvent(new doc.defaultView.Event('fanyu-lyrics-painted'));
    }
    return boxes;
  }
  const curated = [{ ...presets[0], description: "双行跟唱 · 日常推荐", font: "PingFang SC" }, ...templates.curated];
  return { presets, curated, settings, selectEffect, motion, paint };
});



/* ===== track-title-cleaner300.js ===== */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FanyuTrackCleaner300 = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 3.0.0 DJ 曲库「三层去牛皮癣」歌名/歌手清洗器（前后端共用，纯本地离线毫秒级，ES2019 兼容）

  var MEDIA_EXT_RE = /\.(?:mp3|wav|flac|m4a|aac|ogg|opus|wma|aif|aiff|alac|mp4|mov|m4v|mkv|webm|avi)$/i;

  var URL_RE = /(?:https?:\/\/|www\.)[^\s()（）\[\]【】]+|[a-z0-9][a-z0-9\-]{1,30}\.(?:com|cn|net|org|cc|vip|top|xyz|club|music|tv|me)(?:\/[^\s()（）\[\]【】]*)?/gi;
  var CONTACT_RE = /(?:微信|威信|v信|微信号|加微|加v|vx|wx|qq群?|扣扣|企鹅|抖音号?|dy|快手|小红书|电话|手机|联系|定制|买歌|拿歌|私聊|合作|接单|进群|公众号)\s*[:：\-_=+~· ]*[a-z0-9_\-]{3,28}/gi;
  var PHONE_RE = /(?:^|[^\d])1[3-9]\d{9}(?!\d)/g;
  var QQ_TAG_RE = /(?:^|[\s\[\(【（_\-])(?:qq|vx|wx)\s*[:：]?\s*\d{5,12}/gi;
  var PURE_LONG_NUM_RE = /(?:^|[\s_\-\[\(【（])\d{7,12}(?=$|[\s_\-\]\)】）])/g;

  var BRACKET_NOISE_RE = new RegExp(
    '(?:' +
      '\\b(?:remix|rmx|mix|mashup|megamix|medley|bootleg|edit|rework|re-?edit|extended|club|radio|vip|dub|electro|house|bounce|techno|trance|hardstyle|melbourne|progressive|prog|bigroom|vinahouse|future|bass|trap|hiphop|rnb|edm|dj|mc|bpm|hq|sq|hd|mp3|flac|wav|320k|192k|128k|kbps|master|promo|intro|outro|acapella|instrumental|dirty|clean|short|full|ver|version|demo|new|hot|top|tik\\s*tok|douyin)\\b' +
      '|\\b\\d{2,3}\\s*bpm\\b' +
      '|\\b(?:1[0-2]|[1-9])[ab]\\b' +
      '|\\b20[12]\\d\\b' +
      '|慢摇|蹦迪|串烧|夜店|酒吧|包厢|车载|抖音|快手|热歌|爆款|网红|首发|全网|无损|高品质|纯享|完整版|高潮|电音|舞曲|劲爆|重低音|环绕|现场版|主打|暖场|炸场|私货|独家|福利|试听|推荐|必放|必备|神曲|精选|金曲|老歌|经典|版$|微信|加微|联系|定制|拿歌|群|公众号|官网|音乐网|dj|mc' +
    ')',
    'i'
  );

  var TAIL_NOISE_PATTERNS = [
    /\s+[\-_|\/]?\s*(?:dj[\s\u4e00-\u9fa5a-z0-9._\-]{0,20}\s*(?:remix|rmx|mix|edit|mashup|bootleg|电音|慢摇|版)|(?:remix|rmx|sup\s+mix|mix\s+by|edit\s+by|dj\s+mix)\b.*)$/i,
    /\s+[\-_|\/]?\s*(?:electro|house|bounce|vinahouse|hardstyle|melbourne|prog|club|extended|radio)\s+(?:remix|rmx|mix|edit|version|ver)$/i,
    /\s+[\-_|\/]?\s*(?:\d{2,3}\s*bpm|(?:1[0-2]|[1-9])[ab]|320k(?:bps)?|192k|128k|flac|wav|hq|sq|无损|高品质|完整版|纯享版?|高潮版?|抖音热歌|全网首发|夜店必放|酒吧必备|车载慢摇|劲爆舞曲|慢摇|蹦迪|20[12]\d(?:最新|热歌|抖音)?)$/i,
    /\s*[\-_|\/]?\s*(?:[a-z0-9\u4e00-\u9fa5]{0,10}(?:音乐网|舞曲网|电音网|dj网|音乐厅|舞曲站|下载站|资源网))(?:[\s\-_]*[a-z0-9]{1,8})?$/i,
    /\s+[\-_|\/]?\s*dj[a-z0-9\u4e00-\u9fa5._]{1,16}$/i
  ];

  var LEADING_INDEX_RE = /^(?:[#\s]*\d{1,3}[A-Ba-b]?[\.、_\-]\s*|20[0-2]\d\s+(?=[\u4e00-\u9fa5A-Za-z])|\d{1,3}\s+(?=[\u4e00-\u9fa5])|(?:no\.?\s*\d{1,3}[\.、_\-\s]+)|[\[\(【（]\s*[A-Za-z]{0,4}\d{1,4}[A-Za-z]?\s*[\]\)】）]\s*)/i;
  // 中文 DJ 曲库常见的「拼音首字母/分类编号前缀」：如 SN01_、HYN02_、DX05.、DJ08_、A12_、KTV_ 等（不误伤 U2 - / 50 Cent / Maroon 5）
  var LEADING_CATALOG_CODE_RE = /^(?:[#\s]*(?:[A-Za-z]{1,8}\d{1,4}[A-Za-z]?(?:[_\.、]+\s*|\s+(?=[\u4e00-\u9fa5A-Za-z]))|[A-Za-z]{1,6}_(?=\s*[\u4e00-\u9fa5])|\d{2,3}(?:bpm)?[_\.]+(?=\s*[\u4e00-\u9fa5A-Za-z])))/i;
  var GENERIC_OR_MEDLEY_RE = /^(?:unknown|untitled|track\s*\d*|audio\s*\d*|未知(?:歌曲|曲目|歌手|艺人)?|佚名|网络歌手|网络歌曲|群星|va|various\s*artists?|rekordbox\s*曲目|串烧|歌曲合集|连续混音|慢摇串烧|夜店串烧|酒吧串烧|dj串烧|热歌合集|连版)$/i;
  var SITE_OR_DISTRIBUTOR_RE = /(?:音乐网|舞曲网|电音网|dj网|音乐厅|舞曲站|下载站|资源网|dj站|耶耶网|音乐工作室|电音工作室|舞曲制作|官网|中文舞曲|外文舞曲|英文舞曲|粤语舞曲|夜店舞曲|酒吧舞曲|车载舞曲|车载音乐|高音质|无损音乐|^\d{2,4}\s*dj(?:[\u4e00-\u9fa5a-z0-9]*)?$|(?:vvvdj|92cc|djkk|djye|dj520|dj99|dj16|dj88|dj66|dj00|ik123|djdidi|djha|djcc|dj97|a8dj|dj前卫|清风dj|水晶dj|深港dj|爱dj|dj耶耶|dj嘟嘟|dj多多|好听dj|82dj|52dj|92dj))/i;
  var MEDLEY_WORD_RE = /(?:超长串烧|全程串烧|歌曲合集|热歌合集|连续混音|\bmegamix\b|\bmedley\b)/i;
  var LEAK_CHECK_RE = /(?:微信|威信|v信|加微|加v|\bvx\b|\bwx\b|\bqq\b|企鹅|抖音号|快手号|公众号|https?:\/\/|www\.|\.(?:com|cn|net|vip|top)\b|1[3-9]\d{9})/i;

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeText(input) {
    if (typeof input !== 'string') return '';
    return input
      .replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, ' ')
      .replace(/\u3000/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function stripCustomBlockWords(text, blockWords) {
    if (!text || !Array.isArray(blockWords) || !blockWords.length) return text;
    var out = text;
    for (var i = 0; i < blockWords.length; i++) {
      var w = normalizeText(blockWords[i]);
      if (!w || w.length < 2) continue;
      try {
        out = out.replace(new RegExp(escapeRegExp(w), 'gi'), ' ');
      } catch (e) {}
    }
    return out;
  }

  function stripBracketNoise(text) {
    var out = text;
    var bracketRe = /([\[【(（])([^\[【(（\]】)）]{0,120})([\]】)）])/g;
    for (var pass = 0; pass < 4; pass++) {
      var changed = false;
      out = out.replace(bracketRe, function (full, open, inner) {
        var trimmed = normalizeText(inner);
        if (!trimmed) { changed = true; return ' '; }
        if (open === '【' || open === '[') { changed = true; return ' '; }
        if (BRACKET_NOISE_RE.test(trimmed) || LEAK_CHECK_RE.test(trimmed)) {
          changed = true;
          return ' ';
        }
        return full;
      });
      if (!changed) break;
    }
    out = out.replace(/[\[\]【】()（）]\s*[\[\]【】()（）]/g, ' ');
    return out;
  }

  function stripFragmentNoise(input, blockWords) {
    var s = normalizeText(input);
    if (!s) return '';
    s = s.replace(MEDIA_EXT_RE, '');
    s = stripCustomBlockWords(s, blockWords);
    s = s.replace(URL_RE, ' ');
    s = s.replace(CONTACT_RE, ' ');
    s = s.replace(QQ_TAG_RE, ' ');
    s = s.replace(PHONE_RE, ' ');
    s = s.replace(PURE_LONG_NUM_RE, ' ');
    // 先剥离带下划线/点/空格的开头拼音编号前缀（如 SN01_、HYN02_、KTV_），再把剩余下划线转为空格
    for (var k = 0; k < 3; k++) {
      var prevS = s;
      s = s.replace(LEADING_CATALOG_CODE_RE, '').trim();
      s = s.replace(LEADING_INDEX_RE, '').trim();
      if (s === prevS) break;
    }
    s = s.replace(/_+/g, ' ');
    s = stripBracketNoise(s);
    s = normalizeText(s);
    // 括号剥离后可能暴露出新的开头编号，再清理一次
    for (var i = 0; i < 2; i++) {
      var prev0 = s;
      s = s.replace(LEADING_CATALOG_CODE_RE, '').trim();
      s = s.replace(LEADING_INDEX_RE, '').trim();
      if (s === prev0) break;
    }
    for (var pass = 0; pass < 4; pass++) {
      var changed = false;
      for (var j = 0; j < TAIL_NOISE_PATTERNS.length; j++) {
        var next = s.replace(TAIL_NOISE_PATTERNS[j], '').trim();
        if (next !== s) {
          s = next;
          changed = true;
        }
      }
      if (!changed) break;
    }
    s = s.replace(/^[\s\-–—_|\/·•.,，。~`!！?？:：;；]+/, '');
    s = s.replace(/[\s\-–—_|\/·•.,，。~`!！?？:：;；]+$/, '');
    s = normalizeText(s);
    return s;
  }

  function stripOuterBookMarks(s) {
    var m = String(s || '').match(/^《([^《》]+)》$/);
    return m ? m[1].trim() : String(s || '').trim();
  }

  function looksLikeNoiseSegment(seg) {
    var s = normalizeText(seg);
    if (!s) return true;
    if (GENERIC_OR_MEDLEY_RE.test(s)) return true;
    if (SITE_OR_DISTRIBUTOR_RE.test(s)) return true;
    if (LEAK_CHECK_RE.test(s)) return true;
    if (/^(?:\d{1,3}|20[12]\d|\d{2,3}\s*bpm|(?:1[0-2]|[1-9])[ab]|320k|192k|128k|hq|sq|flac|wav|mp3)$/i.test(s)) return true;
    if (/^(?:dj|mc)[\s._\-a-z0-9\u4e00-\u9fa5]{0,18}(?:\s*(?:remix|rmx|mix|edit|电音|慢摇|版))?$/i.test(s)) return true;
    if (/^[\u4e00-\u9fa5\d]{1,8}\s*dj$/i.test(s)) return true;
    if (/^(?:remix|rmx|mix|electro|house|bounce|vinahouse|慢摇|蹦迪|夜店|酒吧|车载|抖音热歌|全网首发|完整版|纯享版?|高潮版?)$/i.test(s)) return true;
    return false;
  }

  function cleanArtistField(rawArtist, blockWords) {
    var raw = normalizeText(rawArtist);
    if (!raw) return '';
    if (SITE_OR_DISTRIBUTOR_RE.test(raw) || GENERIC_OR_MEDLEY_RE.test(raw) || LEAK_CHECK_RE.test(raw)) return '';
    var cleaned = stripOuterBookMarks(stripFragmentNoise(raw, blockWords));
    if (!cleaned) return '';
    if (looksLikeNoiseSegment(cleaned)) return '';
    if (cleaned.length > 48) return '';
    return cleaned;
  }

  function isUsableTitle(title) {
    if (!title) return false;
    if (title.length > 64) return false;
    if (GENERIC_OR_MEDLEY_RE.test(title) || MEDLEY_WORD_RE.test(title)) return false;
    if (LEAK_CHECK_RE.test(title)) return false;
    if (!/[\u4e00-\u9fa5a-zA-Z]/.test(title)) return false;
    if (/^[a-zA-Z]$/.test(title)) return false;
    return true;
  }

  function parseBlockWords(raw) {
    if (Array.isArray(raw)) return raw;
    if (typeof raw !== 'string') return [];
    return raw.split(/[\n,，;；|｜]+/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length >= 2; });
  }

  function cleanTrackDisplay(input) {
    var rawTitle = normalizeText(input && input.title);
    var rawArtist = normalizeText(input && input.artist);
    var blockWords = parseBlockWords(input && input.blockWords);

    if (!rawTitle) {
      return { ok: false, title: '', artist: '', display: '', reason: 'empty' };
    }
    if (MEDLEY_WORD_RE.test(rawTitle)) {
      return { ok: false, title: '', artist: '', display: '', reason: 'medley' };
    }

    var artist = cleanArtistField(rawArtist, blockWords);
    var preTitle = stripFragmentNoise(rawTitle, blockWords);
    if (!preTitle) {
      return { ok: false, title: '', artist: '', display: '', reason: 'stripped_empty' };
    }

    var segments = preTitle.split(/\s+[\-–—|｜]\s+/).map(function (s) {
      return stripFragmentNoise(s, blockWords);
    }).filter(Boolean);
    if (segments.length === 1 && preTitle.indexOf('-') > 0 && preTitle.indexOf('-') < preTitle.length - 1) {
      var tight = preTitle.split(/\s*-\s*/).map(function (s) {
        return stripFragmentNoise(s, blockWords);
      }).filter(Boolean);
      if (tight.length === 2 && tight[0].length >= 1 && tight[1].length >= 1) {
        if (/[\u4e00-\u9fa5]/.test(tight[0]) || /[\u4e00-\u9fa5]/.test(tight[1])) {
          segments = tight;
        }
      }
    }

    var meaningful = segments.filter(function (seg) { return !looksLikeNoiseSegment(seg); });
    var title = '';

    if (meaningful.length === 0) {
      return { ok: false, title: '', artist: '', display: '', reason: 'only_noise' };
    } else if (meaningful.length === 1) {
      title = stripOuterBookMarks(meaningful[0]);
    } else {
      var first = meaningful[0];
      var second = meaningful[1];
      var firstHasBook = /^《.*》$/.test(first);
      var secondHasBook = /^《.*》$/.test(second);
      if (artist) {
        var lowArtist = artist.toLowerCase();
        if (stripOuterBookMarks(first).toLowerCase() === lowArtist) {
          title = stripOuterBookMarks(second);
        } else if (stripOuterBookMarks(second).toLowerCase() === lowArtist) {
          title = stripOuterBookMarks(first);
        } else if (firstHasBook && !secondHasBook) {
          title = stripOuterBookMarks(first);
        } else {
          title = stripOuterBookMarks(second);
        }
      } else if (firstHasBook && !secondHasBook) {
        title = stripOuterBookMarks(first);
        artist = cleanArtistField(second, blockWords);
      } else {
        artist = cleanArtistField(first, blockWords);
        title = stripOuterBookMarks(second);
      }
    }

    title = stripOuterBookMarks(stripFragmentNoise(title, blockWords));
    // 剥离中文歌名尾部紧跟的等长全大写拼音缩写（如「十年 SN」「海屿你 HYN」）
    var pyTail = title.match(/^([\u4e00-\u9fa5]{2,12})\s+([A-Z]{2,12})$/);
    if (pyTail && pyTail[1].length === pyTail[2].length) {
      title = pyTail[1];
    }
    if (artist && artist.toLowerCase() === title.toLowerCase()) artist = '';

    if (!isUsableTitle(title)) {
      return { ok: false, title: '', artist: '', display: '', reason: 'unsafe_or_invalid' };
    }
    if (artist && (LEAK_CHECK_RE.test(artist) || artist.length > 40)) {
      artist = '';
    }

    var display = artist ? '《' + title + '》- ' + artist : '《' + title + '》';
    return { ok: true, title: title, artist: artist, display: display, reason: 'clean' };
  }

  return { cleanTrackDisplay: cleanTrackDisplay, parseBlockWords: parseBlockWords };
});

