// Run with Electron after build. Separate profile, no microphone activation, no requests to models.
const { app, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const wait = ms=>new Promise(resolve=>setTimeout(resolve,ms));
const home = fs.mkdtempSync(path.join(os.tmpdir(),'jlcon-first-'));
process.env.JLCON_HOME=path.join(home,'data');
for(const key of ['JLCON_SHOTS','JLCON_TOUR','JLCON_ALLOW_SIMULATED','JLCON_TOKEN','JLCON_TOKEN_FILE','JLCON_URL']) delete process.env[key];
app.setPath('userData',home);
app.commandLine.appendSwitch('mute-audio');
app.once('browser-window-created',(_event,win)=>{
  win.hide();
  win.webContents.once('did-finish-load',async()=>{
    const js=code=>win.webContents.executeJavaScript(code);
    try{
      const until=async cond=>{for(let i=0;i<200;i++){if(await js(cond))return;await wait(80);}throw new Error(cond);};
      await until("document.querySelector('#welcome').open");
      assert.equal(Menu.getApplicationMenu(),null);
      assert.equal(win.isMenuBarVisible(),false);
      assert.equal(await js("document.querySelector('#i-refresh')===null"),true);
      await js("document.querySelector('#setup-limited').click()");
      await until("!!document.querySelector('#i-refresh')");
      const settings=await js("window.jlcon.rpc('getSettings')");
      assert.ok(!settings.setupPending && !settings.autonomy.enabled && !settings.autoApprove.enabled);
      const audio=await js("(async()=>{const a=await window.jlcon.voice('O relatório está pronto.');const c=new AudioContext();const sound=await c.decodeAudioData(a);await c.close();return sound.duration;})()");
      assert.ok(audio>0.3);
      await js("document.querySelector('#new-project').click(); document.querySelector('#chat-only').click()");
      assert.equal(await js("document.querySelector('#chat-only').getAttribute('aria-pressed')"),'true');
      assert.equal((await js("window.jlcon.rpc('listMissions')")).length,0);
      console.log('PASS first run · no application menu · limited access · no empty project · local PT audio decoded',audio);
    }catch(e){ console.error('FAIL',e.message); }
    finally { win.close(); }
  });
});
require('../dist/main.cjs');
