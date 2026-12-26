Short: Diff hides unit_tests folders

The diff's test filter now also recognizes test folders spelled with an underscore: `unit_tests`, `integration_tests` and `e2e_tests`. Files in them, C++ sources and headers included, stay out of the diff and its +/− totals until you include tests.

Contributed by @diverru (h0x91b/dev-3.0#3072)
