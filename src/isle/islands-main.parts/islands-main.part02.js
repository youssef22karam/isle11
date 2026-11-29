		if ( ! this.shoreSim || this.shifting ) return;
		const size = this.shoreSim.uSize.value;
		const cx = this.shoreSim.uMin.value.x + size / 2;
		const cz = this.shoreSim.uMin.value.y + size / 2;
		const p = this.player.position;
		if ( Math.hypot( p.x - cx, p.z - cz ) > 200 ) this.recentreShoreSim();

	}

	rebuildBreakers() {

		const old = this.breakers;
		this.scene.remove( old.mesh );
		this.breakers = new Breakers( this.renderer, { surface: this.surface, shore: this.shore, terrainData: this.data, sky: this.sky, spray: this.spray, clouds: this.clouds } );
		this.scene.add( this.breakers.mesh );

	}

	// ------------------------------------------------------------ sun (the game's own wiring, from App.js)
	updateSun() {

		const s = this.settings;
		const dir = sunDirectionFromTime( s.timeOfDay ).applyAxisAngle( _up, MathUtils.degToRad( s.sunAzimuth || 0 ) );
		this.atmosphere.sunDir.value.copy( dir );
		const night = MathUtils.smoothstep( - dir.y, 0.02, 0.18 );
		G.night.value = night;
		this.sky.starIntensity.value = night;
		const moon = new Vector3( - dir.x, Math.abs( dir.y ) * 0.8 + 0.25, - dir.z ).normalize();
		this.sky.moonDir.value.copy( moon );
		const light = dir.y > - 0.07 ? dir : moon;
		G.sunDir.value.copy( light );

	}

	applyAtmosphereReadback() {

		const a = this.atmosphere;
		if ( ! a.sunTransmittance ) return;
		const sunTrue = a.sunDir.value;
		const sunUp = sunTrue.y > - 0.07;
		const T = a.sunTransmittance;
		const horizonFade = MathUtils.smoothstep( sunTrue.y, - 0.03, 0.02 );
		let c;
		if ( sunUp ) c = new Color( T[ 0 ], T[ 1 ], T[ 2 ] ).multiplyScalar( SUN_ILLUMINANCE * horizonFade );
		else c = new Color( 0.6, 0.7, 1.0 ).multiplyScalar( 0.12 * G.night.value );
		G.sunColor.value.copy( c );
		const irr = a.skyIrradiance;
		const nightAmb = 0.012 * G.night.value;
		G.skyIrradiance.value.setRGB( irr[ 0 ] + nightAmb * 0.6, irr[ 1 ] + nightAmb * 0.7, irr[ 2 ] + nightAmb );
		G.horizonColor.value.setRGB( a.horizon[ 0 ], a.horizon[ 1 ], a.horizon[ 2 ] );

	}

	// ------------------------------------------------------------ frame (order follows App._frame)
	frame( dt ) {

		const { engine, camera } = this;
		GPU.beginFrame();
		FrameUniforms.fields.frameIndex.value = GPU.frame;
		G.dt.value = dt;
		G.time.value += dt;
		this.envControls.advanceTime( dt ); // the day/night cycle (wraps at 24 h)

		// boat physics first so the cameras follow this frame's pose (App.js)
		this.boatCtl.update( dt );
		this.boatSpray.update( dt );
		if ( this.mode === 'look' ) {

			const target = this.player.mode === 'boat' || this.player.mode === 'deck' ? this.boat.group.position : this.player.position;
			this.lookCam.update( dt, target, camera, ( x, z ) => this.data.heightAt( x, z ) );

		} else {

			this.player.update( dt );
			this.applyStickSpeedCap();

		}
		this.input.endFrame();

		this.updateSun();
		this.atmosphere.update( dt, camera.position.y );
		this.applyAtmosphereReadback();

		this.fft.update( dt );
		this.seaDetail.update( dt );
		this.query.setCamera( camera.position.x, camera.position.z );
		this.boatCtl.queueQueries();
		this.query.update();
		if ( this.query.cpuValid ) {

			const h0 = this.query.cpu[ 0 ];
			const h = Number.isFinite( h0 ) ? h0 : this.camWaterH;
			this.camWaterH = h;
			G.cameraWaterHeight.value = h;
			G.cameraUnderwater.value = camera.position.y < h ? 1 : 0;

		}
		if ( this.caustics ) this.caustics.update();
		this.shoreSim.update();
		if ( this.underwaterLighting ) this.underwaterLighting.update( camera );
		this.freshwater.update( dt, camera, this.camWaterH, this.shifting );
		if ( this.flora ) this.flora.update( dt, camera, this.shifting );
		if ( this.grass ) this.grass.update( dt, camera, this.shifting );
		if ( this.airMotes ) this.airMotes.update( dt, camera, this.camWaterH );
		this.breakers.update( camera );
		this.spray.update();
		if ( this.clouds ) this.clouds.update( dt, camera );
		if ( this.environment ) this.environment.update( dt );
		this.oceanLOD.update( camera );
		this.terrain.update( camera );
		for ( const horizon of this.horizons.values() ) horizon.update( camera );
		this.boat.update( dt );

		// HUD state + the endless world
		const uiMode = this.mode === 'look' ? 'look' : this.player.mode;
		this.hud.setState( uiMode, this.mode === 'look' ? null : this.player.prompt, {
			kn: this.boatCtl.velocity.length() * 1.94384,
			throttle: this.boatCtl.throttle,
		} );
		this.hud.setEnvTime( this.settings.timeOfDay );
		this._shiftCheckT -= dt;
		if ( this._shiftCheckT <= 0 ) { this._shiftCheckT = 0.5; this.maybeShift(); this.maybeFollowShoreSim(); }

		setFrameCamera( camera, engine.width, engine.height );
		this.shadows.render( this.scene, engine.meshRenderer, this.shadows.update( camera, G.sunDir.value ) );
		this.sceneRenderer.render();
		if ( ( GPU.frame & 31 ) === 0 && this.hud.isOpen() ) this.hud.setStats( this.renderer.stats ); // the menu's read-out
		const view = GPU.context.getCurrentTexture().createView();
		this.present.render( { colorViews: [ view ], clear: [ 0, 0, 0, 1 ] } );
		GPU.submit();

	}

	// island29's analog rule — speed follows the push. tidewater's Player
	// reads boolean keys, so after its update we cap the walker's horizontal
	// speed at the stick's fraction of the mode's full speed (direction and
	// physics are untouched; desktop keys never trigger this).
	applyStickSpeedCap() {

		const f = this.input;
		if ( ! f.stickActive || f.stickMag >= 0.97 ) return;
		const p = this.player;
		if ( p.mode !== 'walk' && p.mode !== 'swim' ) return;
		const run = f.down( 'ShiftLeft' ) || f.down( 'ShiftRight' );
		const full = p.mode === 'swim' ? 2.9 : run ? 6.2 : 3.0; // Player's own speed constants
		const cap = full * f.stickMag;
		const hs = Math.hypot( p.velocity.x, p.velocity.z );
		if ( hs > cap && hs > 1e-4 ) {

			const s = cap / hs;
			p.velocity.x *= s;
			p.velocity.z *= s;

		}

	}

}

// ---------------------------------------------------------------- boot helpers
function nextFrame() {

	return new Promise( ( r ) => requestAnimationFrame( r ) );

}
function showLoader( msg ) {

	const l = document.getElementById( 'loader' );
	if ( l ) { l.style.display = ''; document.getElementById( 'loader-text' ).textContent = msg; }

}
function hideLoader() {

	const l = document.getElementById( 'loader' );
	if ( l ) l.style.display = 'none';

}

const loaderText = document.getElementById( 'loader-text' );
const app = new IslandsApp( document.getElementById( 'app' ) );
window.__islands = app;
installExplore( app, { showLoader, hideLoader, nextFrame } );
app.init( ( msg ) => { if ( loaderText ) loaderText.textContent = msg; } ).then( () => {

	hideLoader();
	app.ready = true;
	window.dispatchEvent( new CustomEvent( 'isle:ready' ) );

} ).catch( ( err ) => {

	console.error( err );
	app.failed = err && err.message ? err.message : String( err );
	window.dispatchEvent( new CustomEvent( 'isle:failed' ) );
	if ( loaderText ) {

		const msg = err && err.message ? err.message : String( err );
		const gpuFailure = ! navigator.gpu || /webgpu|adapter/i.test( msg );
		loaderText.innerHTML = 'Could not start.<br>' + msg +
			( gpuFailure ? '<br><br>This experience needs WebGPU (a recent Chrome/Edge, or Safari 26+).' : '' );
		loaderText.style.color = '#ffb4a2';

	}

} );
