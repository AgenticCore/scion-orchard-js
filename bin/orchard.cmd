@echo off
rem Starts scion-orchard on Windows, with code made out of text switched off in Node.
rem The program checks this itself at its start and refuses to run without it.
node --disallow-code-generation-from-strings "%~dp0orchard.mjs" %*
