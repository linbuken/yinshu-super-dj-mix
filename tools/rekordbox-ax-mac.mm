// macOS rekordbox 只读 Accessibility 富采集 N-API 原生模块（rbprobe-tree/v1）。
// 在 Electron 主进程内通过 worker_threads 调用，辅助功能权限归属于「音术 Super DJ Mix」主应用。
// 只读、不弹授权、不操作 rekordbox；语义提取由 src/rekordbox-mac.js 完成，便于跨平台单测。
// 用法：const ax = require('./bin/mac-<arch>/rekordbox-ax.node'); ax.scan(pid, maxNodes, maxMs)
#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>
#include <libproc.h>
#ifndef NAPI_VERSION
#define NAPI_VERSION 8
#endif
#include <node_api.h>
#include <algorithm>
#include <cmath>
#include <cstring>
#include <set>
#include <string>
#include <vector>
#import <dispatch/dispatch.h>

static const int kDefaultMaxNodes = 8000;
static const int kDefaultMaxMs = 6000;
static const int kMaxDepth = 24;
static const NSUInteger kMaxTextLen = 2048;

static int NowMs() {
  return (int)llround([[NSDate date] timeIntervalSince1970] * 1000.0);
}

static double MonotonicSec() {
  return [[NSProcessInfo processInfo] systemUptime];
}

struct ReaderCtx {
  int maxNodes = kDefaultMaxNodes;
  int maxDepth = kMaxDepth;
  double deadline = 0;
  int count = 0;
  bool truncated = false;
  std::set<std::string> errors;
};

static NSString *ToJson(NSDictionary *dict) {
  NSError *err = nil;
  NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&err];
  if (!data) {
    return @"{\"schema\":\"rbprobe-tree/v1\",\"platform\":\"ax\",\"status\":\"read_error\",\"reason\":\"json_encode_failed\",\"reason_code\":\"json_encode_failed\",\"captured_at_monotonic\":0,\"observed_at_ms\":0,\"truncated\":false,\"errors\":[],\"roots\":[]}";
  }
  NSString *s = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  return s ?: @"";
}

static void AddErr(ReaderCtx *ctx, NSMutableSet *local, NSString *code) {
  if (!code.length) return;
  if (ctx) ctx->errors.insert(std::string(code.UTF8String ?: ""));
  if (local) [local addObject:code];
}

// 读取 AX 属性：失败时（非 unsupported/noValue）重试一次；超时/读取失败记入 errors 与本地节点错误。
static CFTypeRef CopyAttr(AXUIElementRef el, CFStringRef attr, ReaderCtx *ctx, NSMutableSet *local) {
  if (!el || !attr) return NULL;
  if (ctx && MonotonicSec() >= ctx->deadline) { ctx->truncated = true; return NULL; }
  CFTypeRef value = NULL;
  AXError err = AXUIElementCopyAttributeValue(el, attr, &value);
  if (err != kAXErrorSuccess && err != kAXErrorAttributeUnsupported && err != kAXErrorNoValue &&
      (!ctx || MonotonicSec() < ctx->deadline)) {
    if (value) { CFRelease(value); value = NULL; }
    err = AXUIElementCopyAttributeValue(el, attr, &value);
  }
  if (err == kAXErrorSuccess) return value;
  if (err != kAXErrorAttributeUnsupported && err != kAXErrorNoValue) {
    AddErr(ctx, local, [NSString stringWithFormat:@"ax_read_%d", (int)err]);
  }
  if (value) CFRelease(value);
  return NULL;
}

static NSString *ReadString(AXUIElementRef el, CFStringRef attr, ReaderCtx *ctx, NSMutableSet *local) {
  CFTypeRef raw = CopyAttr(el, attr, ctx, local);
  if (!raw) return @"";
  NSString *value = @"";
  CFTypeID tid = CFGetTypeID(raw);
  if (tid == CFStringGetTypeID()) {
    id obj = CFBridgingRelease(raw);
    if ([obj isKindOfClass:[NSString class]]) value = (NSString *)obj;
  } else if (tid == CFNumberGetTypeID()) {
    value = [(__bridge NSNumber *)raw stringValue];
    CFRelease(raw);
  } else {
    CFRelease(raw);
  }
  if (!value) return @"";
  if (value.length > kMaxTextLen) {
    if (ctx) ctx->truncated = true;
    value = [value substringToIndex:kMaxTextLen];
  }
  return value ?: @"";
}

static BOOL ReadBool(AXUIElementRef el, CFStringRef attr, ReaderCtx *ctx, NSMutableSet *local, BOOL defVal) {
  CFTypeRef raw = CopyAttr(el, attr, ctx, local);
  if (!raw) return defVal;
  BOOL out = defVal;
  CFTypeID tid = CFGetTypeID(raw);
  if (tid == CFBooleanGetTypeID()) {
    out = CFBooleanGetValue((CFBooleanRef)raw) ? YES : NO;
  } else if (tid == CFNumberGetTypeID()) {
    int v = 0;
    if (CFNumberGetValue((CFNumberRef)raw, kCFNumberIntType, &v)) out = v ? YES : NO;
  }
  CFRelease(raw);
  return out;
}

static BOOL ReadDouble(AXUIElementRef el, CFStringRef attr, ReaderCtx *ctx, NSMutableSet *local, double *out) {
  CFTypeRef raw = CopyAttr(el, attr, ctx, local);
  if (!raw) return NO;
  BOOL ok = NO;
  CFTypeID tid = CFGetTypeID(raw);
  if (tid == CFNumberGetTypeID()) {
    double v = 0;
    if (CFNumberGetValue((CFNumberRef)raw, kCFNumberDoubleType, &v) && std::isfinite(v)) {
      *out = v;
      ok = YES;
    }
  }
  CFRelease(raw);
  return ok;
}

static NSDictionary *ReadFrame(AXUIElementRef el, ReaderCtx *ctx, NSMutableSet *local) {
  CFTypeRef posRaw = CopyAttr(el, kAXPositionAttribute, ctx, local);
  if (!posRaw) return nil;
  CFTypeRef sizeRaw = CopyAttr(el, kAXSizeAttribute, ctx, local);
  if (!sizeRaw) { CFRelease(posRaw); return nil; }
  CGPoint point = CGPointZero;
  CGSize size = CGSizeZero;
  BOOL okPos = (CFGetTypeID(posRaw) == AXValueGetTypeID()) &&
    AXValueGetValue((AXValueRef)posRaw, (AXValueType)kAXValueCGPointType, &point);
  BOOL okSize = (CFGetTypeID(sizeRaw) == AXValueGetTypeID()) &&
    AXValueGetValue((AXValueRef)sizeRaw, (AXValueType)kAXValueCGSizeType, &size);
  CFRelease(posRaw);
  CFRelease(sizeRaw);
  if (!okPos || !okSize) return nil;
  double x = (double)point.x, y = (double)point.y, w = (double)size.width, h = (double)size.height;
  if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(w) || !std::isfinite(h) || w <= 0 || h <= 0) return nil;
  return @{@"x": @(x), @"y": @(y), @"width": @(w), @"height": @(h)};
}

static bool IsLibraryRole(NSString *role) {
  static NSArray<NSString *> *roles = nil;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    roles = @[@"AXTable", @"AXOutline", @"AXList", @"AXRow", @"AXCell", @"AXBrowser"];
  });
  return [roles containsObject:(role ?: @"")];
}

static bool IsAuxiliaryWindow(NSString *role, NSString *subrole, NSString *title, NSString *desc, NSDictionary *frame) {
  if (![role isEqualToString:@"AXWindow"]) return false;
  if (subrole.length > 0 && ![subrole isEqualToString:@"AXStandardWindow"]) return true;
  if ([title.lowercaseString containsString:@"tooltip"] || [desc.lowercaseString containsString:@"tooltip"]) return true;
  if (frame) {
    double w = [frame[@"width"] doubleValue], h = [frame[@"height"] doubleValue];
    if (w < 320 || h < 180) return true;
  }
  return false;
}

static NSDictionary *ReadNode(AXUIElementRef el, int depth, std::vector<AXUIElementRef> &ancestors, ReaderCtx *ctx) {
  if (!el) return nil;
  if (ctx->count >= ctx->maxNodes || depth > ctx->maxDepth || MonotonicSec() >= ctx->deadline) {
    ctx->truncated = true;
    return nil;
  }
  for (AXUIElementRef anc : ancestors) {
    if (anc && CFEqual(anc, el)) {
      ctx->errors.insert("ax_cycle");
      return nil;
    }
  }
  ctx->count++;
  AXUIElementSetMessagingTimeout(el, 0.75f);
  NSMutableSet *localErrors = [NSMutableSet set];

  NSString *role = ReadString(el, kAXRoleAttribute, ctx, localErrors);
  // 菜单栏与曲库列表有大量无关节点，永不遍历/读取其值
  if ([role isEqualToString:@"AXMenuBar"] || IsLibraryRole(role)) return nil;
  NSString *subrole = ReadString(el, kAXSubroleAttribute, ctx, localErrors);
  NSString *title = ReadString(el, kAXTitleAttribute, ctx, localErrors);
  NSDictionary *frame = ReadFrame(el, ctx, localErrors);
  if ([role isEqualToString:@"AXWindow"] && IsAuxiliaryWindow(role, subrole, title, @"", frame)) return nil;

  CFTypeRef rawValue = CopyAttr(el, kAXValueAttribute, ctx, localErrors);
  BOOL valuePresent = NO;
  NSString *value = @"";
  if (rawValue) {
    CFTypeID tid = CFGetTypeID(rawValue);
    if (tid == CFStringGetTypeID()) {
      valuePresent = YES;
      id obj = CFBridgingRelease(rawValue);
      if ([obj isKindOfClass:[NSString class]]) value = (NSString *)obj;
      if (value.length > kMaxTextLen) { ctx->truncated = true; value = [value substringToIndex:kMaxTextLen]; }
    } else if (tid == CFNumberGetTypeID()) {
      valuePresent = YES;
      value = [(__bridge NSNumber *)rawValue stringValue] ?: @"";
      CFRelease(rawValue);
      if (value.length > kMaxTextLen) { ctx->truncated = true; value = [value substringToIndex:kMaxTextLen]; }
    } else {
      CFRelease(rawValue);
    }
  }

  double minVal = 0, maxVal = 0;
  BOOL hasMin = NO, hasMax = NO;
  if ([role isEqualToString:@"AXSlider"]) {
    hasMin = ReadDouble(el, kAXMinValueAttribute, ctx, localErrors, &minVal);
    hasMax = ReadDouble(el, kAXMaxValueAttribute, ctx, localErrors, &maxVal);
  }
  NSString *desc = ReadString(el, kAXDescriptionAttribute, ctx, localErrors);
  // 窗口的 description 也参与辅助窗判定（tooltip 等）；已在取得 frame 后判过一次，这里补充 description 再排除
  if ([role isEqualToString:@"AXWindow"] && IsAuxiliaryWindow(role, subrole, title, desc, frame)) return nil;
  NSString *identifier = ReadString(el, kAXIdentifierAttribute, ctx, localErrors);

  BOOL minimized = NO, modal = NO;
  if ([role isEqualToString:@"AXWindow"]) {
    minimized = ReadBool(el, kAXMinimizedAttribute, ctx, localErrors, NO);
    modal = ReadBool(el, kAXModalAttribute, ctx, localErrors, NO);
  }

  NSMutableArray *childrenOut = [NSMutableArray array];
  CFTypeRef kidsRaw = CopyAttr(el, kAXChildrenAttribute, ctx, localErrors);
  if (kidsRaw) {
    CFTypeID ktid = CFGetTypeID(kidsRaw);
    if (ktid == CFArrayGetTypeID()) {
      NSArray *kids = CFBridgingRelease(kidsRaw);
      ancestors.push_back(el);
      for (id item in kids) {
        if (ctx->truncated && (ctx->count >= ctx->maxNodes || MonotonicSec() >= ctx->deadline)) break;
        AXUIElementRef child = (__bridge AXUIElementRef)item;
        if (!child) continue;
        NSDictionary *cn = ReadNode(child, depth + 1, ancestors, ctx);
        if (cn) [childrenOut addObject:cn];
        if (ctx->truncated && (ctx->count >= ctx->maxNodes || MonotonicSec() >= ctx->deadline)) break;
      }
      ancestors.pop_back();
    } else {
      CFRelease(kidsRaw);
    }
  }

  NSMutableDictionary *n = [NSMutableDictionary dictionary];
  n[@"role"] = role ?: @"";
  n[@"subrole"] = subrole ?: @"";
  n[@"title"] = title ?: @"";
  n[@"value"] = value ?: @"";
  n[@"value_present"] = @(valuePresent);
  if (hasMin) n[@"min_value"] = @(minVal);
  if (hasMax) n[@"max_value"] = @(maxVal);
  n[@"description"] = desc ?: @"";
  n[@"identifier"] = identifier ?: @"";
  n[@"frame"] = frame ?: (id)[NSNull null];
  n[@"minimized"] = @(minimized);
  n[@"modal"] = @(modal);
  n[@"children"] = childrenOut;
  if (localErrors.count > 0) {
    n[@"read_errors"] = [[localErrors allObjects] sortedArrayUsingSelector:@selector(compare:)];
  }
  return n;
}

static NSString *AppVersionForPid(int pid) {
  char pathbuf[PROC_PIDPATHINFO_MAXSIZE];
  memset(pathbuf, 0, sizeof(pathbuf));
  if (proc_pidpath((pid_t)pid, pathbuf, sizeof(pathbuf)) <= 0) return nil;
  NSString *exe = [NSString stringWithUTF8String:pathbuf];
  if (!exe.length) return nil;
  NSRange r = [exe rangeOfString:@".app/Contents/MacOS/"];
  if (r.location == NSNotFound) r = [exe rangeOfString:@".app/"];
  if (r.location == NSNotFound) return nil;
  NSString *appPath = [exe substringToIndex:r.location + 4];
  NSString *plist = [appPath stringByAppendingPathComponent:@"Contents/Info.plist"];
  NSDictionary *info = [NSDictionary dictionaryWithContentsOfFile:plist];
  id ver = info[@"CFBundleShortVersionString"];
  return [ver isKindOfClass:[NSString class]] ? (NSString *)ver : nil;
}

static NSArray *ActiveDisplays(void) {
  NSMutableArray *out = [NSMutableArray array];
  uint32_t count = 0;
  if (CGGetActiveDisplayList(0, NULL, &count) != kCGErrorSuccess || count == 0) return out;
  std::vector<CGDirectDisplayID> ids(count);
  if (CGGetActiveDisplayList(count, ids.data(), &count) != kCGErrorSuccess) return out;
  for (uint32_t i = 0; i < count; i++) {
    CGRect b = CGDisplayBounds(ids[i]);
    [out addObject:@{@"x": @((double)b.origin.x), @"y": @((double)b.origin.y),
                     @"width": @((double)b.size.width), @"height": @((double)b.size.height)}];
  }
  return out;
}

static NSString *CaptureBaseJson(NSString *status, NSString *reason, NSString *reasonCode, int pid, BOOL permission) {
  NSMutableDictionary *dict = [NSMutableDictionary dictionary];
  dict[@"schema"] = @"rbprobe-tree/v1";
  dict[@"platform"] = @"ax";
  dict[@"status"] = status ?: @"read_error";
  dict[@"reason"] = reason ?: @"";
  dict[@"reason_code"] = reasonCode ?: (status ?: @"read_error");
  dict[@"instance_id"] = pid > 0 ? [NSString stringWithFormat:@"pid:%d", pid] : (id)[NSNull null];
  dict[@"app_version"] = [NSNull null];
  dict[@"captured_at_monotonic"] = @(MonotonicSec());
  dict[@"observed_at_ms"] = @(NowMs());
  dict[@"permission"] = @(permission);
  dict[@"truncated"] = @NO;
  dict[@"errors"] = @[];
  dict[@"roots"] = @[];
  dict[@"displays"] = ActiveDisplays();
  return ToJson(dict);
}

static NSString *ScanRekordbox(int32_t wantedPid, int32_t maxNodesIn, int32_t maxMsIn) {
  int maxNodes = maxNodesIn > 50 ? (int)maxNodesIn : kDefaultMaxNodes;
  int maxMs = maxMsIn > 200 ? (int)maxMsIn : kDefaultMaxMs;
  int pid = (int)wantedPid;
  int startMs = NowMs();
  double startMono = MonotonicSec();
  if (pid <= 0) return CaptureBaseJson(@"not_running", @"未找到 rekordbox 进程", @"not_running", 0, NO);

  // 不调用 AXIsProcessTrustedWithOptions：原生模块自身绝不弹授权，授权引导由 Electron 主进程负责
  if (!AXIsProcessTrusted()) {
    return CaptureBaseJson(@"permission_denied", @"未获辅助功能权限", @"accessibility_denied", pid, NO);
  }

  AXUIElementRef app = AXUIElementCreateApplication((pid_t)pid);
  if (!app) return CaptureBaseJson(@"read_error", @"无法创建 rekordbox 辅助功能对象", @"app_element_failed", pid, YES);
  AXUIElementSetMessagingTimeout(app, 0.75f);

  ReaderCtx ctx;
  ctx.maxNodes = maxNodes;
  ctx.deadline = startMono + (double)maxMs / 1000.0;
  std::vector<AXUIElementRef> ancestors;
  NSDictionary *root = ReadNode(app, 0, ancestors, &ctx);
  CFRelease(app);

  NSMutableArray *errorList = [NSMutableArray array];
  for (const std::string &e : ctx.errors) {
    NSString *s = [NSString stringWithUTF8String:e.c_str()];
    if (s) [errorList addObject:s];
  }

  NSMutableDictionary *dict = [NSMutableDictionary dictionary];
  dict[@"schema"] = @"rbprobe-tree/v1";
  dict[@"platform"] = @"ax";
  dict[@"instance_id"] = [NSString stringWithFormat:@"pid:%d", pid];
  NSString *ver = AppVersionForPid(pid);
  dict[@"app_version"] = ver ?: (id)[NSNull null];
  // 与 3.3.0 的 rbprobe 一致：采样时间取本次遍历开始时刻，位置增量与耗时基线对齐
  dict[@"captured_at_monotonic"] = @(startMono);
  dict[@"observed_at_ms"] = @(startMs);
  dict[@"permission"] = @YES;
  dict[@"truncated"] = @(ctx.truncated ? YES : NO);
  dict[@"errors"] = errorList;
  dict[@"roots"] = root ? @[root] : @[];
  dict[@"displays"] = ActiveDisplays();
  dict[@"nodesScanned"] = @(ctx.count);
  dict[@"elapsedMs"] = @(MAX(0, NowMs() - startMs));

  if (ctx.truncated && !root) {
    dict[@"status"] = @"incomplete_tree";
    dict[@"reason"] = @"读取超限或中断";
    dict[@"reason_code"] = @"tree_truncated";
  } else if (!root) {
    dict[@"status"] = @"read_error";
    dict[@"reason"] = @"无法读取 rekordbox 窗口";
    dict[@"reason_code"] = @"no_tree";
  } else {
    dict[@"status"] = @"ready";
    dict[@"reason"] = @"";
    dict[@"reason_code"] = @"ready";
  }
  return ToJson(dict);
}

static napi_value Scan(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3] = {nullptr, nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t pid = 0, maxNodes = kDefaultMaxNodes, maxMs = kDefaultMaxMs;
  if (argc > 0) napi_get_value_int32(env, argv[0], &pid);
  if (argc > 1) napi_get_value_int32(env, argv[1], &maxNodes);
  if (argc > 2) napi_get_value_int32(env, argv[2], &maxMs);
  NSString *json = nil;
  @autoreleasepool {
    json = ScanRekordbox(pid, maxNodes, maxMs);
  }
  napi_value out;
  napi_create_string_utf8(env, json.UTF8String ?: "", NAPI_AUTO_LENGTH, &out);
  return out;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "scan", NAPI_AUTO_LENGTH, Scan, nullptr, &fn);
  napi_set_named_property(env, exports, "scan", fn);
  return exports;
}