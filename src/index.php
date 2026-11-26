<?php include 'includes/header.php'; ?>

<header class="directory-hero">
    <div><h1>Random Tools<span aria-hidden="true">.</span></h1>
        <p>A collection of everyday tools for chance, calculations, and creation. Everything runs in your browser.</p>
    </div>
    <div class="dice-art" aria-hidden="true"><i></i><i></i></div>
</header>

<section aria-labelledby="directory-title">
    <h2 id="directory-title" class="section-label">Tool directory</h2>
    <div class="directory-grid">
        <?php foreach ($PAGES as $file => $tool): ?>
            <?php if ($file === 'index.php') continue; ?>
            <a class="tool-card" href="/<?= $file ?>">
                <div class="card-top"><span class="card-icon"><?= toolIcon($file) ?></span><span class="card-arrow" aria-hidden="true">&#8599;</span></div>
                <h3><?= htmlspecialchars($tool['title']) ?></h3>
                <p><?= htmlspecialchars($tool['description']) ?></p>
            </a>
        <?php endforeach; ?>
    </div>
</section>

<?php include 'includes/footer.php'; ?>
