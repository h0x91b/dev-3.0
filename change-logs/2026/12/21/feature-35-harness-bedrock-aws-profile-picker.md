Short: Pick AWS profiles in the harness Bedrock sign-in

Signing the dev3 harness in to Amazon Bedrock with an AWS profile now offers the profiles in ~/.aws/config and ~/.aws/credentials as a searchable list (any name can still be typed), fills in the profile's region and stores it with the sign-in, and can read profiles from another AWS config file chosen in the in-app file picker. A new Bedrock account is named after its profile, so several are easy to tell apart. Harness turns on Amazon Bedrock now run at all: the bundled harness was missing the Bedrock request code and every turn failed with "Cannot find module". Profile names are blurred in streamer mode. Searchable dropdowns also open when you start typing on them, the first arrow key after typing lands on the first match instead of skipping it, and the file picker now sits above the dialog that opened it, so Escape closes the picker first.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2804)
