@echo off
rem Publishes the web folder to https://carlogbog.github.io
cd /d %~dp0
for /f %%h in ('git subtree split --prefix web') do git push -f site %%h:refs/heads/main

