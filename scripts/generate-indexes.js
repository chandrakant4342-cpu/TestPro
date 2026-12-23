#!/usr/bin/env node
/**
 * Dynamically scans all test directories in the repository and regenerates
 * index.json files (plus data/tests.json testFiles) whenever test JSON sets
 * are added, modified, or deleted.
 */

const fs = require("node:fs");
const path = require("node:path");

const ROOT_DIR = process.cwd();

const IGNORED_DIRS = new Set([
  ".git",
  ".github",
  ".vscode",
  ".idea",
  ".firebase",
  "node_modules",
  "scripts",
  "css",
  "js",
  "icons",
  "dist",
  "build"
]);

const IGNORED_JSON_FILES = new Set([
  "index.json",
  "tests.json",
  "package.json",
  "package-lock.json",
  "manifest.json",
  "firebase.json",
  "firestore.json",
  "tsconfig.json",
  "jsconfig.json",
  ".eslintrc.json",
  ".prettierrc.json",
  "vercel.json",
  "netlify.json"
]);

function toPosixRel(absPath) {
  return `./${path.relative(ROOT_DIR, absPath).split(path.sep).join("/")}`;
}

function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function safeReadJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function writeJsonIfChanged(filePath, dataObj) {
  const nextText = JSON.stringify(dataObj, null, 2) + "\n";
  let prevText = null;
  if (fs.existsSync(filePath)) {
    prevText = fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n");
  }
  if (prevText === nextText) return false;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, nextText, "utf8");
  return true;
}

function isTestSetJson(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  if (!Array.isArray(parsed.questions)) return false;
  return Boolean(parsed.id || parsed.test_id || parsed.title || parsed.test_title);
}

function titleCaseSegment(segment) {
  const special = {
    ssc: "SSC",
    railway: "Railway",
    "state-exams": "State Exams",
    "up-police": "UP Police",
    gk: "GK",
    "static-gk": "Static GK",
    "current-affairs": "Current Affairs",
    sectional: "Sectional Test",
    "full-mock": "FULL MOCK",
    "ssc-cgl": "SSC CGL",
    "ssc-chsl": "SSC CHSL",
    "ssc-mts": "SSC MTS",
    "ssc-cpo": "SSC CPO",
    "ssc-gd": "SSC GD",
    "ssc-steno": "SSC Steno",
    "ssc-je": "SSC JE",
    "rrb-ntpc": "RRB NTPC",
    "rrb-alp": "RRB ALP",
    "rpf-constable": "RPF CONSTABLE",
    "group-d": "Group D"
  };
  const key = String(segment || "").trim().toLowerCase();
  if (special[key]) return special[key];
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function inferDefaultsForDir(relDirPosix) {
  const parts = relDirPosix.split("/").filter(Boolean);
  const dataIdx = parts[0] === "data" ? 1 : 0;
  const examRaw = (parts[dataIdx] || "ssc").toLowerCase();
  const isRailway = examRaw === "railway";
  const isStateExams = examRaw === "state-exams";
  const exam = isRailway ? "Railway" : isStateExams ? "State Exams" : titleCaseSegment(examRaw);
  const section = isRailway ? "railway" : isStateExams ? "state-exams" : examRaw || "ssc";
  const examFolder = isStateExams && parts.length > dataIdx + 2 ? parts[dataIdx + 1].toLowerCase() : "";
  const subjectSeg = parts[parts.length - 1] || examRaw;

  const subSectionMap = {
    economy: "economics",
    "static-gk": "static",
    sectional: "sectional-test"
  };
  const subSection = subSectionMap[subjectSeg.toLowerCase()] || subjectSeg.toLowerCase();
  const examFullMockFolders = new Set([
    "full-mock",
    "ssc-cgl",
    "ssc-chsl",
    "ssc-mts",
    "ssc-cpo",
    "ssc-gd",
    "ssc-steno",
    "ssc-je",
    "rrb-ntpc",
    "rrb-alp",
    "rpf-constable",
    "group-d"
  ]);
  const isFullMockFolder = examFullMockFolders.has(subSection);
  const group =
    subSection === "science"
      ? "science"
      : subSection === "sectional-test"
        ? "sectional"
        : isFullMockFolder
          ? "full-mock"
          : subSection === "maths"
            ? "maths"
            : subSection === "reasoning"
              ? "reasoning"
              : subSection === "english"
                ? "english"
                : "gk";

  const isUpPolice = isStateExams && examFolder === "up-police";
  const marking = isRailway
    ? { correct: 1, wrong: -0.33, unattempted: 0 }
    : isUpPolice
      ? { correct: 2, wrong: 0, unattempted: 0 }
      : { correct: 2, wrong: -0.5, unattempted: 0 };

  return {
    exam,
    section,
    ...(examFolder ? { examFolder } : {}),
    group,
    subSection,
    subject: titleCaseSegment(subjectSeg),
    marking,
    ...(isUpPolice ? { negative_marking: 0, negative_marking_enabled: false } : {}),
    defaultDurationMinutes: isFullMockFolder ? (isRailway ? 90 : isStateExams ? 120 : 60) : 20
  };
}

function scanTree(absDir) {
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  const testFiles = [];
  const childResults = [];
  let hasIndexJson = false;

  for (const entry of entries) {
    const fullPath = path.join(absDir, entry.name);
    const isDir = entry.isDirectory() || (!entry.isFile() && fs.statSync(fullPath).isDirectory());
    if (isDir) {
      if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      childResults.push(scanTree(fullPath));
      continue;
    }

    const isFile = entry.isFile() || fs.statSync(fullPath).isFile();
    if (!isFile) continue;
    const lower = entry.name.toLowerCase();
    if (lower === "index.json") {
      hasIndexJson = true;
      continue;
    }
    if (!lower.endsWith(".json") || IGNORED_JSON_FILES.has(lower)) continue;

    const parsed = safeReadJson(fullPath);
    if (isTestSetJson(parsed)) {
      testFiles.push({
        absPath: fullPath,
        relPath: toPosixRel(fullPath),
        id: String(parsed.id || parsed.test_id || path.basename(entry.name, ".json")),
        title: String(parsed.title || parsed.test_title || parsed.id || parsed.test_id || path.basename(entry.name, ".json"))
      });
    }
  }

  testFiles.sort((a, b) => naturalCompare(a.relPath, b.relPath));

  const relDir = path.relative(ROOT_DIR, absDir).split(path.sep).join("/");
  const isRoot = absDir === ROOT_DIR;
  const isDataRoot = relDir === "data";

  const childIndexes = childResults
    .filter((c) => c.managedIndexRelPath)
    .map((c) => c.managedIndexRelPath)
    .sort(naturalCompare);

  const allDescendantTests = [
    ...testFiles,
    ...childResults.flatMap((c) => c.allDescendantTests)
  ];

  // Manage index.json for:
  // - Any folder (other than repo root & data root) containing test JSON files
  // - Any folder that already has an index.json
  // - Any parent folder (other than repo root & data root) whose subdirectories contain managed index.json files
  const shouldManageIndex =
    !isRoot &&
    !isDataRoot &&
    (testFiles.length > 0 || hasIndexJson || childIndexes.length > 0);

  let managedIndexRelPath = null;
  if (shouldManageIndex) {
    const indexAbsPath = path.join(absDir, "index.json");
    const existing = safeReadJson(indexAbsPath) || {};
    const defaults = inferDefaultsForDir(relDir);

    const orderedSetFiles = (() => {
      const existingOrder = Array.isArray(existing.setFiles) ? existing.setFiles : [];
      const currentByRel = new Map(testFiles.map((t) => [t.relPath, t]));
      const result = [];
      for (const p of existingOrder) {
        if (currentByRel.has(p)) {
          result.push(p);
          currentByRel.delete(p);
        }
      }
      const remaining = Array.from(currentByRel.keys()).sort(naturalCompare);
      return [...result, ...remaining];
    })();

    const isParentContainer = childIndexes.length > 0 && testFiles.length === 0 && !existing.subject;
    const nextIndex = {
      ...existing,
      exam: existing.exam || defaults.exam,
      section: existing.section || defaults.section,
      ...(defaults.examFolder ? { examFolder: existing.examFolder || defaults.examFolder, parent: existing.parent || defaults.section } : {}),
      ...(isParentContainer
        ? {}
        : {
            group: existing.group || defaults.group,
            subSection: existing.subSection || defaults.subSection,
            subject: existing.subject || defaults.subject,
            marking: existing.marking || defaults.marking,
            ...(defaults.negative_marking_enabled === false
              ? {
                  negative_marking: existing.negative_marking ?? 0,
                  negative_marking_enabled: existing.negative_marking_enabled ?? false
                }
              : {}),
            defaultDurationMinutes: existing.defaultDurationMinutes ?? defaults.defaultDurationMinutes
          }),
      ...(childIndexes.length > 0 ? { childIndexes } : {}),
      ...(orderedSetFiles.length > 0 || Array.isArray(existing.setFiles) ? { setFiles: orderedSetFiles } : {}),
      sets: Array.isArray(existing.sets) ? existing.sets : []
    };

    if (childIndexes.length === 0 && "childIndexes" in nextIndex) {
      delete nextIndex.childIndexes;
    }
    if (orderedSetFiles.length === 0 && !existing.setFiles?.length) {
      delete nextIndex.setFiles;
    }

    const updated = writeJsonIfChanged(indexAbsPath, nextIndex);
    if (updated) {
      console.log(`Updated ${toPosixRel(indexAbsPath)}`);
    }
    managedIndexRelPath = toPosixRel(indexAbsPath);
  }

  return {
    absDir,
    relDir,
    managedIndexRelPath,
    testFiles,
    allDescendantTests
  };
}

function syncRootCatalog(discoveredTests) {
  const catalogPath = path.join(ROOT_DIR, "data", "tests.json");
  if (!fs.existsSync(catalogPath)) return;
  const manifest = safeReadJson(catalogPath);
  if (!manifest || typeof manifest !== "object") return;

  const dataTests = discoveredTests.filter((t) => t.relPath.startsWith("./data/"));
  const existingFiles = Array.isArray(manifest.testFiles) ? manifest.testFiles : [];
  const available = new Set(dataTests.map((t) => t.relPath));

  const nextTestFiles = [];
  const seen = new Set();

  for (const p of existingFiles) {
    if (available.has(p) && !seen.has(p)) {
      seen.add(p);
      nextTestFiles.push(p);
    }
  }

  const additions = Array.from(available)
    .filter((p) => !seen.has(p))
    .sort(naturalCompare);
  nextTestFiles.push(...additions);

  const nextManifest = {
    ...manifest,
    testFiles: nextTestFiles,
    tests: Array.isArray(manifest.tests) ? manifest.tests : []
  };

  if (writeJsonIfChanged(catalogPath, nextManifest)) {
    console.log("Updated ./data/tests.json");
  }
}

function main() {
  const result = scanTree(ROOT_DIR);
  syncRootCatalog(result.allDescendantTests);
  console.log(`Index sync complete. Discovered ${result.allDescendantTests.length} test JSON file(s).`);
}

main();
