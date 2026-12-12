<?php
include 'includes/header.php';
?>

<div class="grid grid-cols-1 lg:grid-cols-5 gap-5">

    <!-- Left: option management -->
    <div class="lg:col-span-3 space-y-3">

        <!-- Set selector -->
        <div class="panel p-4">
            <div class="flex flex-wrap items-center gap-2">
                <span class="eyebrow">Set</span>
                <select id="setSelect" aria-label="Set"
                        class="flex-1 min-w-0 field rounded-lg px-3 py-1.5 text-sm text-ink">
                </select>
                <button onclick="promptNewSet()"
                        class="btn-sm">
                    New
                </button>
                <button onclick="renameCurrentSet()"
                        class="btn-sm">
                    Rename
                </button>
                <button onclick="deleteCurrentSet()"
                        class="px-3 py-1.5 btn-danger text-sm">
                    Delete
                </button>
                <button onclick="resetToDefaults()"
                        class="btn-ghost">
                    Defaults
                </button>
            </div>
            <details class="mt-3">
                <summary class="cursor-pointer text-xs text-subtle">Settings <span id="settingsSummary"></span></summary>
                <!-- Static so edits and clicks survive updates; picker.js only syncs values, the origin select and #originList. -->
                <div id="settingsBody" class="mt-3 space-y-3">
                    <div class="flex flex-wrap items-center gap-2 text-xs text-subtle">
                        <label class="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                            <input id="decayOn" type="checkbox" class="accent-accent-strong"
                                   onchange="setSetting('decay', 'on', this.checked)">
                            Decay recent picks
                        </label>
                        <label class="flex items-center gap-1">Strength %
                            <input id="decayStrength" type="number" min="0" max="100" step="5"
                                   onchange="setSetting('decay', 'strength', this.value / 100)"
                                   class="w-16 field rounded px-2 py-1 text-sm text-ink-soft text-center">
                        </label>
                        <label class="flex items-center gap-1">Half-life days
                            <input id="decayHalfLife" type="number" min="0.1" step="0.5"
                                   onchange="setSetting('decay', 'halfLifeDays', this.value)"
                                   class="w-16 field rounded px-2 py-1 text-sm text-ink-soft text-center">
                        </label>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 text-xs text-subtle">
                        <label class="flex items-center gap-2 cursor-pointer flex-1 min-w-0">
                            <input id="distanceOn" type="checkbox" class="accent-accent-strong"
                                   onchange="setSetting('distance', 'on', this.checked)">
                            Prefer nearby
                        </label>
                        <label class="flex items-center gap-1">Half-weight miles
                            <input id="distanceHalfMiles" type="number" min="0.1" step="0.5"
                                   onchange="setSetting('distance', 'halfMiles', this.value)"
                                   class="w-16 field rounded px-2 py-1 text-sm text-ink-soft text-center">
                        </label>
                    </div>
                    <div class="flex flex-wrap items-center gap-2 text-xs text-subtle">
                        <span>From</span>
                        <select id="originSelect" aria-label="Origin" onchange="setOrigin(this.value)"
                                class="flex-1 min-w-0 field rounded-lg px-2 py-1 text-sm text-ink"></select>
                        <button onclick="useMyLocation()" class="btn-xs">
                            Use my location
                        </button>
                    </div>
                    <p id="originWarn" class="text-xs text-faint hidden">Origin has no location yet, so distance is ignored.</p>
                    <div class="space-y-2">
                        <span class="eyebrow">Saved origins</span>
                        <div id="originList" class="space-y-2"></div>
                        <div class="flex items-center gap-2">
                            <input id="originName" type="text" placeholder="Name (e.g. Office)" aria-label="Origin name"
                                   class="flex-1 min-w-0 field rounded-lg px-2 py-1 text-sm text-ink placeholder-subtle">
                            <input id="originCoords" type="text" placeholder="lat, lng" aria-label="Origin lat, lng"
                                   class="flex-1 min-w-0 field rounded-lg px-2 py-1 text-sm text-ink placeholder-subtle font-mono">
                            <button onclick="addOrigin()" class="btn-xs">Add</button>
                        </div>
                    </div>
                </div>
            </details>
        </div>

        <!-- Options list -->
        <div class="panel overflow-hidden">
            <div class="flex items-center gap-2 panel-head">
                <span class="flex-1">Option</span>
                <span class="w-20 text-center">Weight</span>
                <span class="w-12 text-right">Chance</span>
                <span class="w-8"></span>
                <span class="w-8"></span>
            </div>
            <div id="optionList" class="divide-y divide-edge/60"></div>
            <!-- Add row -->
            <div class="flex items-center gap-2 px-4 py-3 border-t border-edge">
                <input id="newName" type="text" placeholder="Add an option..." aria-label="New option name"
                       class="flex-1 field rounded-lg px-3 py-1.5 text-sm text-ink placeholder-subtle">
                <input id="newWeight" type="number" min="0" value="1" aria-label="New option weight"
                       class="w-20 field rounded-lg px-2 py-1.5 text-sm text-ink text-center">
                <button onclick="addOption()" aria-label="Add option"
                        class="w-8 h-8 flex items-center justify-center bg-accent-solid hover:bg-accent-strong rounded-lg text-white text-xl font-bold leading-none transition-colors">
                    +
                </button>
            </div>
        </div>

        <!-- Import / Export -->
        <div class="flex flex-wrap gap-2">
            <button onclick="exportSet()"
                    class="btn-xs">
                Export JSON
            </button>
            <label class="cursor-pointer btn-xs">
                Import JSON
                <input type="file" accept=".json,application/json" class="hidden" onchange="importSet(event)">
            </label>
            <label class="cursor-pointer btn-xs">
                Import CSV
                <input type="file" accept=".csv,text/csv" class="hidden" onchange="importCsv(event)">
            </label>
            <button onclick="clearHistory()"
                    class="btn-ghost">
                Clear history
            </button>
        </div>
    </div>

    <!-- Right: pick + result -->
    <div class="lg:col-span-2 space-y-3">

        <div class="panel p-5 text-center space-y-5">
            <button id="pickBtn" onclick="doPick()"
                    class="w-full py-4 btn-cta text-xl">
                Pick
            </button>
            <div id="result" class="min-h-[72px] flex items-center justify-center">
                <span class="text-subtle text-sm">Press Pick to choose</span>
            </div>
            <div id="weightNote" class="text-xs text-subtle hidden"></div>
            <div id="pickStatus" class="sr-only" aria-live="polite"></div>
            <label class="flex items-center justify-center gap-2 text-xs text-subtle cursor-pointer">
                <input type="checkbox" id="avoidLast" class="accent-accent-strong">
                Don't repeat the last pick
            </label>
        </div>

        <div class="panel overflow-hidden">
            <div class="panel-head">
                Recent picks
            </div>
            <div id="historyList" class="divide-y divide-edge/60 max-h-64 overflow-y-auto">
                <div class="px-4 py-3 text-subtle text-sm">No picks yet</div>
            </div>
        </div>
    </div>
</div>

<script src="/assets/picker-core.js?v=<?= htmlspecialchars($appVersion) ?>"></script>
<script src="/assets/picker.js?v=<?= htmlspecialchars($appVersion) ?>"></script>

<?php include 'includes/footer.php'; ?>
