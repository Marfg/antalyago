/**
 * scripts/stamp-scene-release.mjs
 * node scripts/stamp-scene-release.mjs
 *
 * core/releaseVersion.js'teki SCENE_RELEASE token'ını, sahne/curriculum
 * ESM graph'ı içindeki HER relative import specifier'ına ?v=<RELEASE>
 * olarak damgalar (idempotent — mevcut ?v=... varsa günceller, yoksa
 * ekler). Build sistemi olmayan statik GitHub Pages üzerinde, CDN'in
 * .js dosyalarına uyguladığı saatlerce süren Cache-Control (bkz. görev
 * talimatı) yüzünden, her yeni release ÖNCEDEN HİÇ görülmemiş URL'ler
 * kullanmalı — yalnızca üst seviye <script type="module"> import'larını
 * değil, TÜM transitive local import'ları da versiyonlamak GEREKİR;
 * aksi hâlde yarım sürümleme olur (bkz. görev talimatı Bölüm 2).
 *
 * Kapsam KASITLI olarak dar tutulur: yalnızca aşağıdaki GRAPH_BASENAMES
 * listesindeki (Sahne #1-4 + paylaşılan RuleEngine/curriculum) dosyalara
 * işaret eden import'lar damgalanır. teacher-studio.html'in AI-asistanı/
 * içerik kütüphanesi tarafındaki (learningContext, conceptMap,
 * studentModel, contentStore/Validation/Overrides, teacherAssistant,
 * teacherContentOverrides, contentRetriever vb.) import'ları bu görevin
 * kapsamı DIŞINDA — kasıtlı olarak DOKUNULMAZ.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const releaseSrc = fs.readFileSync(path.join(ROOT, 'core/releaseVersion.js'), 'utf8');
const releaseMatch = releaseSrc.match(/SCENE_RELEASE\s*=\s*['"]([^'"]+)['"]/);
if (!releaseMatch) throw new Error('core/releaseVersion.js içinde SCENE_RELEASE bulunamadı');
const RELEASE = releaseMatch[1];

const manifestPath = path.join(ROOT, 'scene-release.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (manifest.release !== RELEASE) {
  manifest.release = RELEASE;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`scene-release.json güncellendi -> ${RELEASE}`);
}

/** Sahne graph'ının parçası sayılan dosyaların BASENAME'leri — bkz. dosya
    başı notu (kapsam kasıtlı olarak dar). */
const GRAPH_BASENAMES = [
  'sceneRuntime.js', 'eventLog.js', 'curriculum.js', 'boardState.js', 'ruleEngine.js',
  'sceneRegistry.js', 'scene01BoardIntro.js', 'scene02TurnsAndIntersections.js',
  'scene03LibertiesByPosition.js', 'scene04GroupLiberties.js', 'groupLibertyPolicy.js',
  'turnPolicy.js', 'boardZones.js', 'topicEndControls.js', 'sceneTransition.js',
  'sceneBoardAdapter.js', 'sceneProgressAdapter.js', 'boardSound.js', 'welcomeIntro.js', 'topicsMap.js', 'heroBoard.js',
  // KRİTİK DÜZELTME (bkz. görev talimatı): releaseVersion.js ARTIK BARE
  // import edilmiyor — bekçinin kendisi de versioned graph'ın bir
  // parçası, aksi hâlde "o an gerçekte ne çalıştığını yansıtır" iddiası
  // geçersiz kalırdı (bare URL kendisi de saatlerce eski cache'den
  // gelebilirdi — çözülmeye çalışılan sorunun ta kendisi).
  'releaseVersion.js',
  // v3 (2026-08-23.3) — Sahne #5 ve İKİ yeni yardımcı modülü.
  'scene05LibertyAssessment.js', 'libertyAssessmentPolicy.js', 'assessmentTransition.js',
  // v4 (2026-08-25.1) — Sahne #6 ("Taş Alma") ve TEK yeni yardımcı modülü.
  'scene06CaptureBasics.js', 'capturePolicy.js', 'captureScene.js', 'captureNativePolicy.js',
  // v5 (2026-08-25.2) — Sahne #7 ("Taş Alma Uygulamaları") ve TEK yeni
  // yardımcı modülü.
  'scene07CapturePractice.js', 'capturePracticePolicy.js',
  // v6 (2026-08-29.1) — Sahne #8 ("Yasak Hamleler") ve TEK yeni yardımcı
  // modülü.
  'scene08IllegalMoves.js', 'illegalMovePolicy.js', 'illegalNativePolicy.js',
  // v7 (2026-08-31.1) — Sahne #9 ("Ko Kuralı") ve TEK yeni yardımcı modülü.
  'scene09KoRule.js', 'koRulePolicy.js',
  // v9 (2026-09-02.2) — Sahne #10 ("Oyun Sonu ve Sayım") ve TEK yeni
  // yardımcı modülü.
  'scene10EndgameCounting.js', 'endgameCountingPolicy.js',
  'scene15Snapback.js',
  'snapbackLessonPolicy.js',
  'snapbackLessonController.js',
  'snapbackMotionOverlay.js',
  'scene14Net.js',
  'netLessonController.js',
  'netLessonPolicy.js',
  'netScenarioData.js',
  'scene13Ladder.js',
  'ladderLessonController.js',
  'ladderLessonPolicy.js',
  'ladderScenarioData.js',
  'ladderMotionOverlay.js',
  // Ders denetim çubuğu (Merdiven, Ağ, Snapback) — yardım çekmecesi.
  'lessonHelpDrawer.js',
  'scene11TwoEyes.js', 'twoEyesPolicy.js', 'eyeAnalysis.js', 'scene12Connections.js', 'connectionShapesPolicy.js',
  // Robot sayfası: eski goAI.js önbellekten gelirse tüm sayfa başlamadan durur.
  'goAI.js', 'robotGame.js', 'robotScoring.js', 'handicapLadder.js', 'hintTools.js', 'robotSearch.js',
  // Dil katmanı (TR/EN/RU): ana sayfa, robot ve tema betiği aynı örneği paylaşmalı.
  'i18n.js',
];

/** Import satırı içerebilecek, graph'a dahil dosyalar + HTML entry point'leri. */
const SCAN_FILES = [
  'learning-scenes.html',
  'teacher-studio.html',
  'index.html', 'home/heroBoard.js', 'robot.html', 'robot/robotPage.js', 'core/theme.js',
  'core/robotGame.js', 'core/hintTools.js', 'core/robotSearch.js', 'workers/goAI.worker.js',
  'core/ruleEngine.js', 'core/curriculum.js',
  'scenes/scene01BoardIntro.js',
  'scenes/scene02TurnsAndIntersections.js',
  'scenes/scene03LibertiesByPosition.js',
  'scenes/scene04GroupLiberties.js',
  'scenes/topicEndControls.js',
  'scenes/groupLibertyPolicy.js',
  'adapters/sceneBoardAdapter.js',
  'scenes/scene05LibertyAssessment.js',
  'scenes/libertyAssessmentPolicy.js',
  'scenes/scene06CaptureBasics.js',
  'scenes/capturePolicy.js',
  'scenes/captureScene.js',
  'scenes/captureNativePolicy.js',
  'scenes/scene07CapturePractice.js',
  'scenes/capturePracticePolicy.js',
  'scenes/scene08IllegalMoves.js',
  'scenes/illegalMovePolicy.js', 'scenes/illegalNativePolicy.js',
  'scenes/scene09KoRule.js',
  'scenes/koRulePolicy.js',
  'scenes/scene10EndgameCounting.js',
  'scenes/endgameCountingPolicy.js',
  'scenes/scene15Snapback.js',
  'scenes/snapbackLessonPolicy.js',
  'scenes/snapbackLessonController.js',
  'scenes/scene14Net.js',
  'scenes/netLessonController.js',
  'scenes/netLessonPolicy.js',
  'scenes/scene13Ladder.js',
  'scenes/ladderLessonController.js',
  'scenes/ladderLessonPolicy.js',
  'scenes/scene11TwoEyes.js', 'scenes/scene12Connections.js', 'scenes/connectionShapesPolicy.js', 'scenes/twoEyesPolicy.js', 'core/eyeAnalysis.js',
];

const importLineRe = /(from\s+['"])(\.[\w./-]+\.js)(\?[^'"]*)?(['"])/g;

let totalGraphEdges = 0;
let filesActuallyWritten = 0;
for (const rel of SCAN_FILES) {
  const filePath = path.join(ROOT, rel);
  const original = fs.readFileSync(filePath, 'utf8');
  let edgesInFile = 0;
  const updated = original.replace(importLineRe, (full, pre, specPath, _oldQuery, post) => {
    const base = specPath.split('/').pop();
    if (!GRAPH_BASENAMES.includes(base)) return full; // kapsam dışı — DOKUNMA
    edgesInFile++;
    return `${pre}${specPath}?v=${RELEASE}${post}`;
  });
  totalGraphEdges += edgesInFile;
  // GERÇEK idempotency: içerik ZATEN güncelse dosyaya YAZMA (mtime'ı
  // gereksiz bump etme) — yalnız GERÇEKTEN değişince yaz+raporla (bkz.
  // görev talimatı: "arka arkaya iki çalıştırmada ikinci çalıştırma diff
  // üretmesin").
  if (updated !== original) {
    fs.writeFileSync(filePath, updated);
    filesActuallyWritten++;
    console.log(`stamped ${edgesInFile} import(s) in ${rel} (İÇERİK DEĞİŞTİ)`);
  } else if (edgesInFile > 0) {
    console.log(`${rel}: ${edgesInFile} graph import zaten güncel — DEĞİŞİKLİK YOK`);
  }
}

// Robot sayfasının import satırı olmayan bağlantıları: stil, tema, giriş modülü,
// worker adresleri ve worker içi dinamik importlar. Ekleri olmazsa tarayıcı yeni
// sayfayı eski dosyalarla açabilir.
const ROBOT_LINKS = {
  'robot.html': /((?:href|src)="(?:styles\/[\w-]+\.css|core\/theme\.js)|import\('\.\/robot\/robotPage\.js)(?:\?v=[^"']*)?(["'])/g,
  'robot/robotPage.js': /(new Worker\('\.\/workers\/[\w.]+\.js)(?:\?v=[^']*)?(')/g,
  'workers/robotEngine.worker.js': /(import\('\.\.\/core\/\w+\.js)(?:\?v=[^']*)?(')/g,
};
for (const [rel, pattern] of Object.entries(ROBOT_LINKS)) {
  const filePath = path.join(ROOT, rel);
  const original = fs.readFileSync(filePath, 'utf8');
  const updated = original.replace(pattern, `$1?v=${RELEASE}$2`);
  if (updated !== original) {
    fs.writeFileSync(filePath, updated);
    filesActuallyWritten++;
    console.log(`${rel}: bağlantılar damgalandı`);
  }
}

console.log(`\nRELEASE=${RELEASE}  toplam graph edge=${totalGraphEdges}  yazılan dosya=${filesActuallyWritten}`);
