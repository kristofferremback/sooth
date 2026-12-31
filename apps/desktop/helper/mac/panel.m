// What the stone's window needs of a Mac that Electron doesn't offer.
//
// Keeps a click on the stone from making Sooth the app in front, which would take the cursor from the app that someone
// writes in. Electron's `type: "panel"` promises that too, but macOS 27 activates the app all the same, and macOS 26 when
// the click comes from a program (https://github.com/electron/electron/issues/53889). There is no public call for it.
//
// And shows the pointing hand over the stone. Without a private property, only the app in front decides how the pointer
// looks, and Sooth never is. Chromium leaves it alone too in a window that has no focus.
#import <AppKit/AppKit.h>
#import <dlfcn.h>

@interface NSWindow (Private)
- (void)_setPreventsActivation:(BOOL)prevents;
@end

static void letPointerChange(void) {
  int (*connection)(void) = dlsym(RTLD_DEFAULT, "CGSMainConnectionID");
  int (*set)(int, int, CFStringRef, CFTypeRef) = dlsym(RTLD_DEFAULT, "CGSSetConnectionProperty");
  if (connection && set) set(connection(), connection(), CFSTR("SetsCursorInBackground"), kCFBooleanTrue);
}

/** Electron lets the pointer through wherever there is nothing to click. */
static void pointAt(NSPanel *panel) {
  __block BOOL wasOver = NO;
  NSEventMask moves = NSEventMaskMouseMoved | NSEventMaskMouseEntered | NSEventMaskMouseExited;
  [NSEvent addLocalMonitorForEventsMatchingMask:moves handler:^(NSEvent *event) {
    BOOL isOver = panel.isVisible && !panel.ignoresMouseEvents && NSPointInRect(NSEvent.mouseLocation, panel.frame);
    if (isOver) [NSCursor.pointingHandCursor set];
    else if (wasOver) [NSCursor.arrowCursor set];
    wasOver = isOver;
    return event;
  }];
}

/** What Electron calls when it loads this: a Node add-on that offers nothing. */
__attribute__((visibility("default"))) void *napi_register_module_v1(void *env, void *exports) {
  letPointerChange();
  for (NSWindow *window in NSApp.windows) {
    if (!(window.styleMask & NSWindowStyleMaskNonactivatingPanel)) continue;
    if ([window respondsToSelector:@selector(_setPreventsActivation:)]) [window _setPreventsActivation:YES];
    else NSLog(@"Clicks on the stone take the cursor from other apps.");
    pointAt((NSPanel *)window);
  }
  return exports;
}
