// =====================================================================
// In-game "Exit" button for Training, every mission and Survival.
// Tapping it pauses the game and asks for confirmation (HTML dialog in
// index.html), so a stray tap doesn't throw away a good run.
// =====================================================================

(function () {
    var playStates = [
        { state: tutorialState, back: 'levels', message: 'You can come back to Training any time.' },
        { state: level1State, back: 'levels', message: 'Your progress in this mission will be lost.' },
        { state: level2State, back: 'levels', message: 'Your progress in this mission will be lost.' },
        { state: mainState, back: 'levels', message: 'Your progress in this mission will be lost.' },
        { state: survivalState, back: 'modes', message: 'This run will end and its time won’t be saved.' }
    ];

    var current = null;   // entry of playStates whose dialog is open

    function addExitButton(entry) {
        var state = entry.state;
        var btn = game.add.text(12, 88, 'Exit', {
            font: '34px armalite', fill: '#ffffff', stroke: '#000000', strokeThickness: 5
        });
        btn.inputEnabled = true;
        btn.input.useHandCursor = true;
        btn.events.onInputOver.add(function () { btn.fill = scenery.mouseOverTextColor; });
        btn.events.onInputOut.add(function () { btn.fill = '#ffffff'; });
        btn.events.onInputDown.add(function () {
            if (!btn.visible) return;
            if (typeof startClickSound === 'function') startClickSound();
            openDialog(entry);
        });
        state.exitBtn = btn;
    }

    // True when (x, y) is on the Exit or fullscreen button, so tapping
    // them doesn't also launch a missile.
    function overButton(state, x, y) {
        var buttons = [state.exitBtn, state.fullscreenBtn];
        for (var i = 0; i < buttons.length; i++) {
            var b = buttons[i];
            if (b && b.game && b.visible) {
                var r = b.getBounds();
                r.inflate(12, 12);
                if (r.contains(x, y)) return true;
            }
        }
        return false;
    }

    // The round is over (result popup or Survival results showing):
    // hide Exit so the player uses the popup's own button, which saves
    // mission progress.
    function roundOver(state) {
        return !!state.gameEnded || !!(state.popup && state.popup.game);
    }

    function openDialog(entry) {
        current = entry;
        document.getElementById('exitMessage').textContent = entry.message;
        document.getElementById('exitOverlay').style.display = 'flex';
        game.paused = true;
    }

    function closeDialog() {
        document.getElementById('exitOverlay').style.display = 'none';
        game.paused = false;
    }

    window.agniExitCancel = function () {
        closeDialog();
        current = null;
    };

    window.agniExitConfirm = function () {
        var entry = current;
        current = null;
        closeDialog();
        if (!entry) return;
        entry.state.allowFire = false;
        entry.state.gameEnded = true;
        if (typeof stopStartSound === 'function') stopStartSound();
        if (emitter) emitter.on = false;
        raining = false;
        stageOptionState.view = entry.back;
        game.state.start('stage');
    };

    playStates.forEach(function (entry) {
        var state = entry.state;
        var create = state.create, update = state.update, fire = state.fire;

        state.create = function () {
            create.apply(this, arguments);
            addExitButton(entry);
        };

        if (update) {
            state.update = function () {
                update.apply(this, arguments);
                if (this.exitBtn && this.exitBtn.visible && roundOver(this)) this.exitBtn.visible = false;
            };
        }

        if (fire) {
            state.fire = function (x, y) {
                if (overButton(this, x, y)) return;
                return fire.apply(this, arguments);
            };
        }
    });
})();
