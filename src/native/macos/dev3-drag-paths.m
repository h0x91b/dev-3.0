// dev3-drag-paths — reads the file paths on the macOS drag pasteboard.
//
// WKWebView hands a dropped file to the page as a File without its host path.
// The drag source (Finder) writes the file URLs to NSPasteboardNameDrag at drag
// start, and they stay there after the drop until the next drag begins, so the
// host can read them back. The caller matches them to the dropped File by name,
// size and mtime — see decisions/2026/11/28/oversized-drop-path-from-drag-pasteboard.md.
//
// Built by scripts/build-native-macos.sh into dist/native/dev3-drag-paths.dylib.

#import <AppKit/AppKit.h>
#include <string.h>

// Writes the paths as NUL-terminated UTF-8 strings back to back into `buffer`.
// Returns the byte count written, or 0 (no paths) when they do not fit.
// Runs on the Bun thread, not the AppKit main thread; an Objective-C exception
// escaping here would abort the app, so any one reads as "no paths".
int32_t dev3_drag_file_paths(char *buffer, int32_t capacity) {
	@try {
	@autoreleasepool {
		NSPasteboard *pasteboard = [NSPasteboard pasteboardWithName:NSPasteboardNameDrag];
		NSArray<NSURL *> *urls = [pasteboard readObjectsForClasses:@[ [NSURL class] ]
		                                                   options:@{ NSPasteboardURLReadingFileURLsOnlyKey : @YES }];
		NSMutableData *out = [NSMutableData data];
		for (NSURL *url in urls) {
			const char *path = url.path.fileSystemRepresentation;
			if (path == NULL) continue;
			[out appendBytes:path length:strlen(path) + 1];
		}
		if (capacity < 0 || out.length > (NSUInteger)capacity) return 0;
		memcpy(buffer, out.bytes, out.length);
		return (int32_t)out.length;
	}
	} @catch (NSException *exception) {
		return 0;
	}
}
