// macOS rekordbox 只读 UI Automation（Accessibility API）N-API 原生模块。
// 在 Electron 主进程 / Node 进程内直接运行，辅助功能权限归属于「音术 Super DJ Mix」主应用，
// 避免独立 helper 进程在 macOS TCC 中被当成另一个程序而无法继承授权。
// 用法：const ax = require('./bin/mac-<arch>/rekordbox-ax.node'); ax.scan(pid, maxNodes, maxMs)
#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#ifndef NAPI_VERSION
#define NAPI_VERSION 8
#endif
#include <node_api.h>
#include <cmath>
#include <vector>

static int NowMs() {
  return (int)llround([[NSDate date] timeIntervalSince1970] * 1000.0);
}

static NSString *ToJson(NSDictionary *dict) {
  NSError *err = nil;
  NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&err];
  if (!data) {
    return @"{\"status\":\"read_error\",\"source\":\"uia\",\"running\":true,\"nodes\":[],\"texts\":[],\"error\":\"json_encode_failed\"}";
  }
  NSString *s = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  return s ?: @"";
}

static NSString *AttrString(AXUIElementRef el, CFStringRef attr) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &value) != kAXErrorSuccess || !value) return @"";
  NSString *out = @"";
  CFTypeID tid = CFGetTypeID(value);
  if (tid == CFStringGetTypeID()) {
    out = CFBridgingRelease(value);
  } else if (tid == CFNumberGetTypeID()) {
    out = [(__bridge NSNumber *)value stringValue];
    CFRelease(value);
  } else {
    CFRelease(value);
  }
  return out ?: @"";
}

static NSArray *AttrArray(AXUIElementRef el, CFStringRef attr) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &value) != kAXErrorSuccess || !value) return @[];
  if (CFGetTypeID(value) != CFArrayGetTypeID()) {
    CFRelease(value);
    return @[];
  }
  NSArray *arr = CFBridgingRelease(value);
  return arr ?: @[];
}

static BOOL GetPoint(AXUIElementRef el, CFStringRef attr, CGPoint *out) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &value) != kAXErrorSuccess || !value) return NO;
  BOOL ok = NO;
  if (CFGetTypeID(value) == AXValueGetTypeID()) {
    ok = AXValueGetValue((AXValueRef)value, (AXValueType)kAXValueCGPointType, out);
  }
  CFRelease(value);
  return ok;
}

static BOOL GetSize(AXUIElementRef el, CFStringRef attr, CGSize *out) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(el, attr, &value) != kAXErrorSuccess || !value) return NO;
  BOOL ok = NO;
  if (CFGetTypeID(value) == AXValueGetTypeID()) {
    ok = AXValueGetValue((AXValueRef)value, (AXValueType)kAXValueCGSizeType, out);
  }
  CFRelease(value);
  return ok;
}

static NSString *ElementText(AXUIElementRef el) {
  NSArray *attrs = @[
    (__bridge NSString *)kAXTitleAttribute,
    (__bridge NSString *)kAXValueAttribute,
    (__bridge NSString *)kAXDescriptionAttribute
  ];
  NSCharacterSet *ws = [NSCharacterSet whitespaceAndNewlineCharacterSet];
  for (NSString *a in attrs) {
    NSString *s = AttrString(el, (__bridge CFStringRef)a);
    s = [s stringByTrimmingCharactersInSet:ws];
    if (s.length > 0) return s;
  }
  return @"";
}

static NSString *ScanRekordbox(int32_t wantedPid, int32_t maxNodesIn, int32_t maxMsIn) {
  int maxNodes = maxNodesIn > 50 ? (int)maxNodesIn : 900;
  int maxMs = maxMsIn > 500 ? (int)maxMsIn : 5000;
  int pid = (int)wantedPid;

  NSMutableDictionary *dict = [NSMutableDictionary dictionary];
  dict[@"source"] = @"uia";
  dict[@"at"] = @(NowMs());
  dict[@"nodes"] = @[];
  dict[@"texts"] = @[];
  dict[@"nodesScanned"] = @0;
  dict[@"totalNodes"] = @0;
  dict[@"truncated"] = @NO;
  dict[@"elapsedMs"] = @0;
  dict[@"windowTitle"] = @"";

  if (pid <= 0) {
    dict[@"status"] = @"not_running";
    dict[@"running"] = @NO;
    dict[@"pid"] = [NSNull null];
    return ToJson(dict);
  }
  dict[@"pid"] = @(pid);
  dict[@"running"] = @YES;

  NSDictionary *trustOpts = @{@"AXTrustedCheckOptionPrompt": @NO};
  if (!AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)trustOpts)) {
    dict[@"status"] = @"read_error";
    dict[@"permission"] = @NO;
    dict[@"error"] = @"accessibility_not_trusted";
    return ToJson(dict);
  }
  dict[@"permission"] = @YES;

  int start = NowMs();
  AXUIElementRef app = AXUIElementCreateApplication((pid_t)pid);
  if (!app) {
    dict[@"status"] = @"window_unavailable";
    dict[@"error"] = @"app_element_failed";
    return ToJson(dict);
  }
  AXUIElementSetMessagingTimeout(app, 1.5f);

  NSArray *windows = AttrArray(app, kAXWindowsAttribute);
  if (windows.count == 0) {
    CFTypeRef fv = NULL;
    if (AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute, &fv) == kAXErrorSuccess && fv) {
      if (CFGetTypeID(fv) == AXUIElementGetTypeID()) {
        AXUIElementRef fw = (AXUIElementRef)fv;
        windows = @[(__bridge id)fw];
      }
      CFRelease(fv);
    }
  }
  if (windows.count == 0) {
    CFRelease(app);
    dict[@"status"] = @"window_unavailable";
    dict[@"error"] = @"no_window";
    dict[@"elapsedMs"] = @(MAX(0, NowMs() - start));
    return ToJson(dict);
  }

  // 选择面积最大的窗口作为主窗口，避免误选弹窗/菜单。
  AXUIElementRef root = NULL;
  double bestArea = -1;
  for (id item in windows) {
    AXUIElementRef w = (__bridge AXUIElementRef)item;
    CGSize sz;
    double area = 0;
    if (GetSize(w, kAXSizeAttribute, &sz)) area = MAX(0, sz.width) * MAX(0, sz.height);
    if (!root || area > bestArea) { root = w; bestArea = area; }
  }
  if (!root) {
    CFRelease(app);
    dict[@"status"] = @"window_unavailable";
    dict[@"error"] = @"no_window";
    return ToJson(dict);
  }

  NSString *windowTitle = AttrString(root, kAXTitleAttribute);
  if (windowTitle.length == 0) windowTitle = AttrString(app, kAXTitleAttribute);

  NSMutableArray *nodes = [NSMutableArray array];
  NSMutableArray *texts = [NSMutableArray array];
  NSMutableSet *seen = [NSMutableSet set];
  std::vector<AXUIElementRef> stack;
  CFRetain(root);
  stack.push_back(root);
  int scanned = 0;
  BOOL truncated = NO;
  const NSUInteger maxTexts = 240;

  while (!stack.empty()) {
    if (scanned >= maxNodes || (NowMs() - start) > maxMs || texts.count >= maxTexts) {
      truncated = YES;
      break;
    }
    AXUIElementRef el = stack.back();
    stack.pop_back();
    scanned++;
    NSArray *kids = AttrArray(el, kAXChildrenAttribute);
    NSString *raw = ElementText(el);
    if (raw.length >= 1 && raw.length <= 160 && ![seen containsObject:raw]) {
      [seen addObject:raw];
      int x = 0, y = 0, w = 0, h = 0;
      CGPoint p;
      CGSize sz;
      if (GetPoint(el, kAXPositionAttribute, &p) && GetSize(el, kAXSizeAttribute, &sz)) {
        x = (int)llround(p.x);
        y = (int)llround(p.y);
        w = (int)llround(sz.width);
        h = (int)llround(sz.height);
      }
      [texts addObject:raw];
      [nodes addObject:@{
        @"t": raw, @"x": @(x), @"y": @(y), @"w": @(w), @"h": @(h), @"off": @NO
      }];
    }
    for (NSInteger i = (NSInteger)kids.count - 1; i >= 0; i--) {
      AXUIElementRef child = (__bridge AXUIElementRef)kids[(NSUInteger)i];
      if (!child) continue;
      CFRetain(child);
      stack.push_back(child);
    }
    CFRelease(el);
  }
  for (AXUIElementRef e : stack) CFRelease(e);
  CFRelease(app);

  dict[@"status"] = @"ok";
  dict[@"windowTitle"] = windowTitle ?: @"";
  dict[@"nodes"] = nodes;
  dict[@"texts"] = texts;
  dict[@"nodesScanned"] = @(scanned);
  dict[@"totalNodes"] = @(scanned);
  dict[@"truncated"] = @(truncated);
  dict[@"elapsedMs"] = @(MAX(0, NowMs() - start));
  return ToJson(dict);
}

static napi_value Scan(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3] = {nullptr, nullptr, nullptr};
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t pid = 0, maxNodes = 900, maxMs = 5000;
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