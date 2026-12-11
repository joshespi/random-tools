<?php
$PAGES = [
    'index.php'      => ['nav' => 'All tools'],
    'picker.php'     => ['title' => 'Weighted Picker',      'description' => 'Add options, assign weights, pick. Optional decay for recent picks and distance weighting. Saves named sets locally with import/export and CSV import.', 'subtitle' => 'Higher weight = picked more often. Chances shown for today. Use the Details button for day-of-week bonuses and location; set decay and distance in set settings.'],
    'passphrase.php' => ['title' => 'Passphrase Generator', 'description' => 'Word-based passphrases with configurable count, delimiter, casing, and appended digits or symbols.', 'subtitle' => 'Live preview — tweak settings and the phrases regenerate.'],
    'keygen.php'     => ['title' => 'Key Generator', 'description' => 'Random keys and secrets in base64, hex or UUID form. Presets for Laravel APP_KEY, JWT secrets and more.', 'subtitle' => 'Pick a preset or set your own length, encoding and prefix.'],
    'tip.php'        =>['title' => 'Tip Calculator',       'description' => 'Bill amount, tip percentage, and split. Shows tip, total, and per-person breakdown.', 'subtitle' => 'Enter the bill, pick a tip, split however many ways.'],
    'dice.php'       => ['title' => 'Dice Roller',          'description' => 'Roll d4–d100, any count, with a flat modifier. Animated tumble and roll history.', 'subtitle' => 'Pick a die, set the count and modifier, roll.'],
    'coin.php'       => ['title' => 'Coin Flip',            'description' => 'Animated heads-or-tails flip with streak tracking and flip history.', 'subtitle' => 'Flip a coin. Streaks and history are saved locally.'],
    'meme.php'       => ['title' => 'Meme Builder',         'description' => 'Pick a template or upload a background, drag text onto it, download as PNG. Nothing is uploaded or stored.', 'subtitle' => 'Pick a template or upload your own image, drag text onto it, and download. Nothing is uploaded or stored — it all stays in your browser.'],
    'storyvoice.php' => ['title' => 'Storyvoice',           'description' => 'Turn text into an MP3 narration with a choice of voices. Text is sent to the server to be narrated; audio is deleted after 24 hours.', 'subtitle' => 'Paste or import a story, pick a narrator, and download the MP3. Your text is sent to the server to be narrated, and MP3s are deleted after 24 hours.'],
];
