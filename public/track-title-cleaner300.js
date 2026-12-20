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
