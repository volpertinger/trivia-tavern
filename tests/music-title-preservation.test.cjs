const {test}=require('node:test'),assert=require('node:assert/strict'),{readFileSync}=require('node:fs'),path=require('node:path');
test('current track is shown in the top-right music label on the shared desktop screen', () => {
  const hostPages = ['games/demo/index.html', 'games/polnoch/index.html'];
  for (const page of hostPages) {
    const html = readFileSync(path.join(__dirname, '..', page), 'utf8');
    assert.match(html, /id="track-name" class="music-now-playing"/);
    assert.equal([...html.matchAll(/id="track-name"/g)].length, 1);
    assert.ok(html.indexOf('id="track-name"') < html.indexOf('id="sound"'));
  }
  const stage = readFileSync(path.join(__dirname, '../core/stage.js'), 'utf8');
  assert.match(stage, /musicTitle: currentMusicTitle/);
  assert.match(stage, /if \(latest\) publish\(latest\)/);
  assert.match(require('./style-source.cjs').styleSource(path.join(__dirname, '../core/styles.css')), /\.music-now-playing\s*\{[^}]*position: fixed;[^}]*top:[^}]*right:/s);
});

