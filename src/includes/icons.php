<?php
function toolIcon(string $file): string
{
    static $paths = [
        'index.php' => '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
        'picker.php' => '<path d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 4-3 5-5m2-4c2-3 3-3 5-3h3m-4-4 4 4-4 4"/>',
        'passphrase.php' => '<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
        'keygen.php' => '<circle cx="8" cy="9" r="5"/><path d="m12 12 8 8 2-2-2-2 1-1-2-2-1 1"/><circle cx="7" cy="8" r=".7"/>',
        'tip.php' => '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M8 7h8m-8 5h2m4 0h2m-8 5h2m4 0h2"/>',
        'dice.php' => '<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M7.5 7.5h.1M12 12h.1m4.4 4.5h.1" stroke-width="3"/>',
        'coin.php' => '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="6"/><path d="m12 9-2 2m2-2v6"/>',
        'meme.php' => '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-4 3 2 4-5 5 6"/>',
        'storyvoice.php' => '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-4 0h8"/>',
    ];
    return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">' . ($paths[$file] ?? '') . '</svg>';
}
