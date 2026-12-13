Short: Image viewer no longer crashes the app

Fixed a crash ("Minified React error #300") when the image viewer was open and its list of shared images got shorter, for example when it was reopened for the same task with fewer images: one hook ran after an early return, so the viewer rendered fewer hooks than before and took the whole window down.
