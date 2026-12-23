// Validate the site pages with html-validate's JS API instead of its CLI.
// The v11 CLI expands file arguments with fs.globSync (Node 22+ only), which
// breaks on the Node 20 runners still used by CI; the validator core itself
// runs fine on Node 20.
import { HtmlValidate, FileSystemConfigLoader } from 'html-validate';

const files = ['index.html', 'downloads.html', 'submit-wallpaper.html', '404.html'];
const validator = new HtmlValidate(new FileSystemConfigLoader());
let failed = false;

for (const file of files) {
  const report = await validator.validateFile(file);
  for (const result of report.results) {
    for (const msg of result.messages) {
      const level = msg.severity === 2 ? 'error' : 'warning';
      console.log(`${file}:${msg.line}:${msg.column} ${level} [${msg.ruleId}] ${msg.message}`);
    }
    if (result.errorCount > 0) failed = true;
  }
}

process.exit(failed ? 1 : 0);
