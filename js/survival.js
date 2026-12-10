// =====================================================================
// Survival mode: endless enemy missiles, unlimited Agni missiles.
// The game ends only when every building in the city is destroyed,
// then shows how long the player survived.
//
// Reuses the city, buildings and hit handling of the level-based mode
// (mainState in gl.js); only the rules that differ are defined here.
// =====================================================================

var SURVIVAL = {
    // Time between enemy launches: starts here and shortens as time
    // passes, but never drops below the minimum.
    startInterval: 2600,      // ms
    minInterval: 900,         // ms
    intervalDropPerSecond: 8, // ms shorter for every second survived

    // Speed mix. Each launch picks a speed at random using these weights
    // [VerySlow, Slow, Normal, Fast, VeryFast]. The mix slides from
    // `early` to `late` over `rampSeconds`, so fast missiles get more common.
    early: [3, 3, 2, 1, 0],
    late: [0, 1, 2, 3, 3],
    rampSeconds: 300
};

function formatSurvivalTime(ms) {
    var total = Math.floor(ms / 1000);
    var h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
    function two(n) { return (n < 10 ? '0' : '') + n; }
    // The game's stencil font has no ':' so times are written as 2m 05s.
    if (h > 0) return h + 'h ' + two(m) + 'm ' + two(s) + 's';
    return m + 'm ' + two(s) + 's';
}

function survivalBestMs() {
    return parseInt(safeStorage.get('survivalBest'), 10) || 0;
}

var survivalState = Object.assign({}, mainState, {
    create: function () {
        this.allowFire = false;
        this.running = false;
        this.gameEnded = false;
        this.buildingDestroyed = false;
        this.shotsFired = 0;
        this.enemyFired = 0;
        this.enemyDead = 0;
        this.hits = 0;
        this.elapsed = 0;          // ms survived
        this.intercepted = 0;      // enemy missiles destroyed by Agni
        this.cityHits = 0;         // enemy missiles that hit a building
        // No limits in this mode.
        this.maxShots = Infinity;
        this.maxEnemy = Infinity;
        this.maxHits = Infinity;

        new SceneBuilder(this);

        // Top bar: time on the left, destroyed on the right, hits in the middle.
        this.friendlyremaininglbl.text = 'Time 0m 00s';
        this.enemyremaininglbl.text = '0 Destroyed';
        this.healthwarninglbl.text = '0 hits';

        this.help.setText('Survival\n\nUnlimited Agni missiles. The attack never stops.\n' +
            'Some missiles are slow, some are fast,\nand fast ones get more common over time.\n' +
            'Survive as long as any building stands.');
        this.help.alpha = 1;
        this.help.y = game.world.centerY - 200;

        emitter = game.add.emitter(game.world.centerX, 0, 400);
        emitter.width = game.world.width;
        emitter.height = game.world.height - scenery.launcher.height;
        emitter.makeParticles('rain');
        emitter.minParticleScale = 0.1;
        emitter.maxParticleScale = 0.5;
        emitter.setYSpeed(300, 500);
        emitter.setXSpeed(-5, 5);
        emitter.minRotation = 0;
        emitter.maxRotation = 0;

        this.startstage.events.onInputDown.add(function (item) {
            var tween = game.add.tween(item).to({ alpha: 0 }, 600, Phaser.Easing.Linear.None, true, 300);
            tween.onComplete.add(function (sprite) {
                startSound();
                sprite.destroy();
                this.help.destroy();
                this.allowFire = true;
                this.running = true;
                this.createBomb();
            }, this);
        }, this);

        game.time.events.loop(20000, this.setDayCycle, this);
        game.time.events.loop(30000, this.startRaining, this);

        game.input.onDown.add(this._handleFire, this);
    },

    update: function () {
        mainState.update.call(this);   // firing, collisions, clean-up

        if (this.running && !this.gameEnded) {
            // Clamp so a paused tab or slow frame doesn't add a jump.
            this.elapsed += Math.min(game.time.elapsedMS, 250);
            this.friendlyremaininglbl.text = 'Time ' + formatSurvivalTime(this.elapsed);

            if (this.cityDestroyed()) {
                this.gameEnded = true;
                this.running = false;
                this.allowFire = false;
                game.time.events.add(2000, this.showResults, this);
            }
        }
    },

    // Every building layer gone = city destroyed.
    cityDestroyed: function () {
        var layers = [this.bd1layer, this.bd2layer, this.bd3layer, this.bd5layer, this.bd6layer,
            this.bd7layer, this.bd8layer, this.bd10layer, this.bd12layer, this.bd14layer, this.lotusside1];
        for (var i = 0; i < layers.length; i++) {
            if (layers[i] && layers[i].alive) return false;
        }
        return true;
    },

    // Launch one enemy missile, then schedule the next one.
    createBomb: function () {
        if (this.gameEnded) return;

        var x = Math.floor(Math.random() * game.world.width) + 1;
        var x2 = Math.floor(Math.random() * game.world.width) + 1;
        var missile = new EnemyMissile(this.game, x, -200, x2, game.world.height, this.pickSpeed());
        showEntryRipple(x);
        missile.fire();
        this.enemyFired += 1;
        this.bombs.add(missile);

        var seconds = this.elapsed / 1000;
        var delay = Math.max(SURVIVAL.minInterval, SURVIVAL.startInterval - seconds * SURVIVAL.intervalDropPerSecond);
        game.time.events.add(delay, this.createBomb, this);
    },

    pickSpeed: function () {
        var t = Math.min(1, (this.elapsed / 1000) / SURVIVAL.rampSeconds);
        var speeds = [MSpeed.VerySlow, MSpeed.Slow, MSpeed.Normal, MSpeed.Fast, MSpeed.VeryFast];
        var weights = speeds.map(function (_, i) {
            return SURVIVAL.early[i] + (SURVIVAL.late[i] - SURVIVAL.early[i]) * t;
        });
        var total = weights.reduce(function (a, b) { return a + b; }, 0);
        var r = Math.random() * total;
        for (var i = 0; i < speeds.length; i++) {
            r -= weights[i];
            if (r < 0) return speeds[i];
        }
        return MSpeed.Normal;
    },

    // Same as level mode, but marks explosions made by Agni missiles so
    // only those count as kills (a missile hitting a building or the
    // ground also explodes and can take out other missiles nearby).
    fire: function (x, y) {
        if (game.time.now <= nextFire) return;
        var startpoint = { x: this.mstation.x + scenery.launcher.alfl, y: game.world.height - (scenery.ground.height + scenery.launcher.ahfg) };
        nextFire = game.time.now + fireRate;
        showTapRipple(x, y);
        var f = new Friend(this.game, startpoint.x, startpoint.y, x, y);
        f.explosionSignal.add(function () {
            this.showExplosion(f.x, f.y);
            var last = this.explosions.getTop();
            if (last) last.fromAgni = true;
        }, this);
        this.shotsFired += 1;
        this.friends.add(f);
    },

    // An explosion caught an enemy missile.
    bombCollisionWithExplosion: function (bomb, explosion) {
        if (!bomb.alive) return;
        if (explosion.fromAgni) this.intercepted += 1;
        this.killEnemy(bomb);
        this.updateStats();
    },

    bombCollisionWithFriend: function (bomb, friend) {
        if (!bomb.alive) return;
        this.intercepted += 1;
        mainState.bombCollisionWithFriend.call(this, bomb, friend);
        this.updateStats();
    },

    updateStats: function () {
        this.enemyremaininglbl.text = this.intercepted + ' Destroyed';
        this.healthwarninglbl.text = this.cityHits + (this.cityHits === 1 ? ' hit' : ' hits');
    },

    // Called by the building hit handlers. Flash harder as more of the city falls.
    showHealth: function () {
        flashScreenRed(this.cityHits, 40);
    },

    showResults: function () {
        stopStartSound();
        var self = this;
        var best = survivalBestMs();
        var isBest = this.elapsed > best;
        if (isBest) safeStorage.set('survivalBest', Math.floor(this.elapsed));

        var cx = game.world.centerX, cy = game.world.centerY;
        var shade = game.add.graphics(0, 0);
        shade.beginFill(0x000000, 0.72);
        shade.drawRect(0, 0, game.world.width, game.world.height);
        shade.endFill();
        shade.alpha = 0;
        game.add.tween(shade).to({ alpha: 1 }, 500, Phaser.Easing.Linear.None, true);

        var items = [];
        function text(y, str, style) {
            var t = game.add.text(cx, y, str, style);
            t.anchor.set(0.5);
            t.alpha = 0;
            items.push(t);
            return t;
        }

        text(cy - 250, 'The City Has Fallen', scenery.levelNameStyle);
        text(cy - 160, 'You survived', scenery.commonTextStyle);
        text(cy - 85, formatSurvivalTime(this.elapsed), { font: '96px armalite', fill: '#E8C252', align: 'center' });
        text(cy - 5, isBest ? 'New best time!' : 'Best ' + formatSurvivalTime(best),
            { font: '36px armalite', fill: isBest ? '#E8C252' : '#ffffff', align: 'center' });
        text(cy + 75, this.intercepted + ' missiles destroyed     ' + this.cityHits + ' hit the city',
            scenery.commonTextStyle);

        function button(x, label, onClick) {
            var b = text(cy + 190, label, scenery.buttonTextStyle);
            b.x = x;
            b.inputEnabled = true;
            b.input.useHandCursor = true;
            b.events.onInputOver.add(function () { b.fill = scenery.mouseOverTextColor; });
            b.events.onInputOut.add(function () { b.fill = scenery.mouseOutTextColor; });
            b.events.onInputDown.add(function () {
                startClickSound();
                // Natural break for an ad (skipped if ads are off).
                agniLevelBreak(onClick);
            });
        }
        button(cx - 200, 'Play Again', function () { game.state.start('survival'); });
        button(cx + 200, 'Menu', function () {
            stageOptionState.view = 'modes';
            game.state.start('stage');
        });

        items.forEach(function (t, i) {
            game.add.tween(t).to({ alpha: 1 }, 500, Phaser.Easing.Linear.None, true, 300 + i * 120);
        });
    }
});

// Building hit handlers: count every enemy missile that hits the city,
// then let the level-mode handler damage the building as usual.
Object.keys(mainState).forEach(function (key) {
    if (key.indexOf('enemyhit') !== 0 || typeof mainState[key] !== 'function') return;
    var original = mainState[key];
    survivalState[key] = function (layer, enemy) {
        if (!enemy.alive) return;
        this.cityHits += 1;
        original.call(this, layer, enemy);
        this.updateStats();
    };
});

game.state.add('survival', survivalState);
