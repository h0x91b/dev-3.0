// dev3-session-end — lets a macOS logout, restart or shutdown go through.
//
// Electrobun's app delegate answers every quit request with NSTerminateCancel and then quits by itself. macOS reads
// that answer as "this app refuses" and stops the whole logout. This shim replaces applicationShouldTerminate: and
// answers NSTerminateLater when the quit Apple event says the session ends; any other quit goes to Electrobun's own
// implementation, unchanged.
//
// Bun hears about it through the callback, saves what it can and exits. If it does not within DEADLINE_SECONDS, the
// shim itself agrees to end the app: a hung app must never hold up a shutdown.
//
// Threading: installed on the AppKit main thread (dev3_session_end_init is called from the Bun worker); the callback
// is a threadsafe JSCallback without arguments.
//
// Built by scripts/build-native-macos.sh into dist/native/dev3-session-end.dylib.

#import <AppKit/AppKit.h>
#import <objc/runtime.h>

typedef void (*dev3_session_end_cb)(void);
typedef NSApplicationTerminateReply (*dev3_should_terminate)(id, SEL, NSApplication *);

static const int DEADLINE_SECONDS = 12;
static const AEKeyword QUIT_REASON = 'why?';

static dev3_session_end_cb gCallback = NULL;
static dev3_should_terminate gOriginal = NULL;
static BOOL gInstalled = NO;
static BOOL gEnding = NO;

static BOOL sessionEnds(void) {
	NSAppleEventDescriptor *event = NSAppleEventManager.sharedAppleEventManager.currentAppleEvent;
	if (event == nil || event.eventID != kAEQuitApplication) return NO;
	NSAppleEventDescriptor *reason = [event attributeDescriptorForKeyword:QUIT_REASON];
	if (reason == nil) reason = [event paramDescriptorForKeyword:QUIT_REASON];
	switch (reason.typeCodeValue) {
		case 'logo': // kAELogOut
		case 'rlgo': // kAEReallyLogOut
		case 'rrst': // kAEShowRestartDialog
		case 'rsdn': // kAEShowShutdownDialog
		case 'rest': // kAERestart
		case 'shut': // kAEShutDown
		case 'quia': // kAEQuitAll
			return YES;
		default:
			return NO;
	}
}

static NSApplicationTerminateReply shouldTerminate(id self, SEL command, NSApplication *app) {
	// Electrobun agrees by itself once it is on its way out.
	if (gEnding || !sessionEnds()) return gOriginal(self, command, app);
	gEnding = YES;
	// The run loop is modal until the answer, so the timer is a dispatch one, off the main thread.
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, DEADLINE_SECONDS * NSEC_PER_SEC), dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
		_exit(0);
	});
	gCallback();
	return NSTerminateLater;
}

int dev3_session_end_init(dev3_session_end_cb callback) {
	if (callback == NULL) return 0;
	gCallback = callback;
	dispatch_async(dispatch_get_main_queue(), ^{
		if (gInstalled) return;
		Method method = class_getInstanceMethod([NSApp.delegate class], @selector(applicationShouldTerminate:));
		if (method == NULL) return;
		gInstalled = YES;
		gOriginal = (dev3_should_terminate)method_setImplementation(method, (IMP)shouldTerminate);
	});
	return 1;
}
