<?php
require_once __DIR__ . '/pages.php';
$current = basename($_SERVER['PHP_SELF']);
$page = $PAGES[$current] ?? null;
$fullTitle = empty($page['home']) && !empty($page['title']) ? $page['title'] . ' · Random Tools' : 'Random Tools';
$metaDesc = $page['description'] ?? 'A small collection of everyday tools: pickers, dice, passphrases and more. Almost everything runs in your browser.';
// Deployed commit hash, written by scripts/deploy.sh. Locally, fall back to the CSS build time so edits still bust caches.
$appVersion = trim((string) @file_get_contents(__DIR__ . '/../VERSION'))
    ?: 'dev-' . (@filemtime(__DIR__ . '/../assets/app.css') ?: 0);
?><!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="theme-color" content="#101923">
    <link rel="manifest" href="/manifest.json">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <title><?= htmlspecialchars($fullTitle) ?></title>
    <meta name="description" content="<?= htmlspecialchars($metaDesc) ?>">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="Random Tools">
    <meta property="og:title" content="<?= htmlspecialchars($fullTitle) ?>">
    <meta property="og:description" content="<?= htmlspecialchars($metaDesc) ?>">
    <link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/fonts/dm-sans-latin-400-normal.woff2">
    <link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/fonts/barlow-condensed-latin-700-normal.woff2">
    <link rel="stylesheet" href="/assets/app.css?v=<?= htmlspecialchars($appVersion) ?>">
    <?= $extraHead ?? '' ?>
    <script>
        if ('serviceWorker' in navigator) {
            window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js?v=<?= rawurlencode($appVersion) ?>').catch(() => {}));
        }
    </script>
    <script src="/assets/app.js?v=<?= htmlspecialchars($appVersion) ?>"></script>
</head>
<body class="page-<?= htmlspecialchars(basename($current, '.php')) ?> text-ink min-h-screen font-sans antialiased">

<a href="#workspace" class="skip-link">Skip to content</a>
<header class="rail">
    <a class="brand" href="/index.php"><span class="brand-mark" aria-hidden="true"></span>Random Tools</a>
    <button type="button" class="menu-toggle" aria-controls="tool-nav" aria-expanded="false">Tools <span aria-hidden="true">&#9776;</span></button>
    <nav id="tool-nav" aria-label="Main">
        <?php foreach ($PAGES as $file => $navPage): ?>
            <a href="/<?= $file ?>"<?= !empty($navPage['home']) ? ' class="nav-home"' : '' ?><?= $current === $file ? ' aria-current="page"' : '' ?>>
                <?= toolIcon($file) ?>
                <?= htmlspecialchars($navPage['nav'] ?? $navPage['title']) ?>
            </a>
        <?php endforeach; ?>
    </nav>
</header>
<div class="work-area">
<main id="workspace" tabindex="-1">
<?php if (empty($page['home']) && !empty($page['title'])): ?>
    <header class="tool-heading">
        <div class="heading-icon"><?= toolIcon($current) ?></div>
        <div><h1><?= htmlspecialchars($page['title']) ?></h1><p><?= htmlspecialchars($page['subtitle'] ?? '') ?></p></div>
    </header>
<?php endif; ?>
