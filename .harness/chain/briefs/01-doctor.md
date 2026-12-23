Commit: fix: doctor finds hook scripts when node is a quoted path

Not in the plan; this is a bug found on a real Windows install.
`extractCommandScript` in `scripts/doctor.js` only understands commands that begin with bare `node` or `node.exe`.
A settings command such as `"C:\Program Files\nodejs\node.exe" "C:\somewhere\hooks\session-length-guard.js"` gives
null, so doctor reports "Missing hook script" for a script that exists.

- Accept node given as bare `node`, as an unquoted absolute path, or as a single- or double-quoted absolute path that
  may contain spaces, with `/` or `\`, with or without `.exe`. Keep today's variable expansion.
- A script that really is missing must still be reported, and the message must name the script path.
- The same problem repeated for several events should be reported once, listing the events.
- Tests in `tests/doctor.test.js`: each accepted form with an existing script (no problem reported), one with a missing
  script, and the grouped message. Use temporary directories.
- Add a line to the changelog under an unreleased 0.2.0 heading.
