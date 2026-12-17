// Local fallback for machines with no installed Portuguese voice. No audio leaves the app.
const {parentPort} = require('node:worker_threads');
const speak = require('mespeak');
speak.loadConfig(require('mespeak/src/mespeak_config.json'));
speak.loadVoice(require('mespeak/voices/pt.json'));
parentPort.on('message', line => {
  const wav = speak.speak(line,{voice:'pt',speed:158,rawdata:'arraybuffer'});
  parentPort.postMessage(wav,[wav]);
});
