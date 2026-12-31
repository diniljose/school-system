@echo off
REM Installs the tools that read PDFs and photos for "Questions from my notes", then checks them.
REM Double-click this file. It runs in this backend folder only.
cd /d "%~dp0"
echo.
echo Installing packages in %CD% ...
echo (this needs the internet once and can take a few minutes)
echo.
call npm install
if errorlevel 1 (
  echo.
  echo npm install FAILED. Please copy the red error lines above and send them.
  pause
  exit /b 1
)
echo.
echo Checking the reading tools:
node -e "const m=['tesseract.js','@tesseract.js-data/eng/package.json','@tesseract.js-data/osd/package.json','@napi-rs/canvas','pdfjs-dist/package.json','an-array-of-english-words'];let ok=true;for(const x of m){try{require.resolve(x);console.log('  OK      '+x)}catch(e){ok=false;console.log('  MISSING '+x)}}try{require('@napi-rs/canvas').createCanvas(10,10);console.log('  OK      picture library works on this computer')}catch(e){ok=false;console.log('  PROBLEM picture library: '+e.message)}console.log(ok?'\nAll good. Now stop the backend and start it again.':'\nSomething is missing. Send a screenshot of this window.')"
echo.
pause
