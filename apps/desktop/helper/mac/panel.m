// Keeps a click on the stone from making Sooth the app in front, which would take the cursor from the app that someone
// writes in. Electron's `type: "panel"` promises that too, but macOS 27 activates the app all the same, and macOS 26 when
// the click comes from a program (https://github.com/electron/electron/issues/53889). There is no public call for it.
#import <AppKit/AppKit.h>

@interface NSWindow (Private)
- (void)_setPreventsActivation:(BOOL)prevents;
@end

/** What Electron calls when it loads this: a Node add-on that offers nothing. */
__attribute__((visibility("default"))) void *napi_register_module_v1(void *env, void *exports) {
  for (NSWindow *window in NSApp.windows) {
    if (!(window.styleMask & NSWindowStyleMaskNonactivatingPanel)) continue;
    if ([window respondsToSelector:@selector(_setPreventsActivation:)]) [window _setPreventsActivation:YES];
    else NSLog(@"Clicks on the stone take the cursor from other apps.");
  }
  return exports;
}
