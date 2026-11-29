				if ( z - r < z0 ) z0 = z - r;
				if ( z + r > z1 ) z1 = z + r;

			}

		}

		return ( cell.bb = [ x0, y0, z0, x1, y1, z1 ] );

	}

	// Pass 2: the blocks are written sector by sector round the eye, so what one view sees lies together in
	// every buffer. A near layer that casts shadows is copied to the end of its far twin's buffer as well:
	// those are the instances the twin draws, at its own low detail, into the far shadow cascade.
	_writeCells( list, set, cellSize, eyeX, eyeZ ) {

		const order = sectorOrder( list, eyeX, eyeZ, cellSize );
		set.begin( list.length );
		for ( const c of list ) {

			const b = this._cellBounds( c.cell );
			set.set( c.idx, c.bx + b[ 0 ], b[ 1 ], c.bz + b[ 2 ], c.bx + b[ 3 ], b[ 4 ], c.bz + b[ 5 ] );

		}

		for ( const c of order ) {

			const jobs = c.jobs;
			for ( let j = 0; j < jobs.length; j += 2 ) {

				const layer = jobs[ j ], src = jobs[ j + 1 ], count = src.length / FLORA_RECORD;
				this._copy( layer, layer.w, src, c.bx, c.bz );
				layer.spans.push( c.idx, layer.w, count );
				layer.w += count;
				const twin = layer.twin;
				if ( twin && twin.n + twin.tailN + count <= twin.room ) {

					const at = twin.n + twin.tailN;
					this._copy( twin, at, src, c.bx, c.bz );
					twin.tailSpans.push( c.idx, at, count );
					twin.tailN += count;

				}

			}

			c.jobs = null;

		}

	}

	_uploadLayer( layer ) {

		const total = layer.n + layer.tailN;
		layer.geometry.instanceCount = layer.n;
		layer.mesh.visible = total > 0;
		if ( total === 0 ) return;
		if ( Array.isArray( layer.buffer.updateRanges ) ) {

			layer.buffer.updateRanges.length = 0;
			layer.buffer.updateRanges.push( { start: 0, count: total * FLORA_RECORD } );

		}
		layer.buffer.needsUpdate = true;

	}

	// What of a layer one pass draws (called for every pass, with that pass's camera): the runs of instances
	// whose cells reach into the camera's frustum. In the shadow passes a caster with a far twin is drawn in full
	// detail in the near cascades and by its twin in the last one.
	_runs( layer, camera ) {

		if ( ! camera || ! camera.projectionMatrix || ! camera.matrixWorldInverse ) return null; // no view to cull by: drawn whole
		let spans = layer.spans;
		if ( camera.isShadowCamera ) {

			const farCascade = camera.cascadeCount > 1 && camera.cascadeIndex === camera.cascadeCount - 1;
			if ( layer.lodOf ) {

				if ( ! farCascade ) return NO_RUNS;
				spans = layer.tailSpans;

			} else if ( layer.twin && farCascade ) return NO_RUNS;

		}

		if ( ! spans.length ) return NO_RUNS;
		// While the island loads every layer is drawn once in full, whatever the view: its pipeline is then compiled
		// behind the loading screen (as it always was) and not when the plant first comes into sight.
		if ( CullState.drawWhole ) {

			const whole = layer.whole || ( layer.whole = [ 0, 0 ] );
			whole[ 0 ] = spans[ 1 ];
			whole[ 1 ] = spans[ spans.length - 2 ] + spans[ spans.length - 1 ] - spans[ 1 ];
			return whole;

		}

		const view = this.cull.view( camera );
		return visibleRuns( spans, layer.cells, view, layer.runs[ view.slot ] || ( layer.runs[ view.slot ] = [] ), layer.gap );

	}

	_activeCells( cells, cellSize, radius, ccx, ccz, vx, vz ) {

		const d = this.data;
		const n = Math.ceil( ( radius + cellSize ) / cellSize );
		const list = [];
		for ( let dz = - n; dz <= n; dz ++ ) {

			for ( let dx = - n; dx <= n; dx ++ ) {

				const cx = ccx + dx, cz = ccz + dz;
				const cell = cells.get( cx + ',' + cz );
				if ( ! cell || cell.empty ) continue;
				const dist = Math.hypot( ( cx + 0.5 ) * cellSize - vx, ( cz + 0.5 ) * cellSize - vz );
				if ( dist > radius + cellSize * 0.75 ) continue;
				const bx = cx * cellSize - d.offsetX, bz = cz * cellSize - d.offsetZ;
				list.push( { cell, dist, bx, bz, mx: bx + cellSize * 0.5, mz: bz + cellSize * 0.5, jobs: [] } );

			}

		}

		return list.sort( ( a, b ) => a.dist - b.dist );

	}

	_rebuildMacro( vx, vz ) {

		this._macroDirty = false;
		const d = this.data, t = this.tier, L = this.layers;
		const macroKeys = [
			'palmNear0', 'palmNear1', 'palmNear2', 'palmNear3',
			'palmFar0', 'palmFar1', 'palmFar2', 'palmFar3',
			'tfNear0', 'tfNear1', 'tfNear2', 'tfFar0', 'tfFar1', 'tfFar2',
			'blNear0', 'blNear1', 'blNear2', 'blFar0', 'blFar1', 'blFar2',
			'banNear0', 'banNear1', 'banNear2', 'banFar0', 'banFar1', 'banFar2',
			'mgNear0', 'mgNear1', 'mgNear2', 'mgFar0', 'mgFar1', 'mgFar2',
			'cypNear0', 'cypNear1', 'cypNear2', 'cypFar0', 'cypFar1', 'cypFar2',
			'mossNear0', 'mossNear1',
			'snagNear0', 'snagNear1', 'snagFar0', 'snagFar1',
		];
		this._resetLayers( macroKeys );
		const near = this._activeCells( this.macroCells, MACRO_CELL, t.macroRadius, this._macroCX, this._macroCZ, vx, vz );

		const putLOD = ( nearKey, farKey, src, c, isNear ) => {

			if ( ! src ) return;
			if ( ! ( isNear && this._take( c, L[ nearKey ], src ) ) ) this._take( c, L[ farKey ], src );

		};

		for ( const c of near ) {

			const isNear = c.dist < t.nearTree;
			for ( let i = 0; i < 4; i ++ ) putLOD( 'palmNear' + i, 'palmFar' + i, c.cell[ 'palm' + i ], c, isNear );
			for ( let i = 0; i < 3; i ++ ) {

				putLOD( 'tfNear' + i, 'tfFar' + i, c.cell[ 'tf' + i ], c, isNear );
				putLOD( 'blNear' + i, 'blFar' + i, c.cell[ 'bl' + i ], c, isNear );
				putLOD( 'banNear' + i, 'banFar' + i, c.cell[ 'ban' + i ], c, isNear );
				putLOD( 'mgNear' + i, 'mgFar' + i, c.cell[ 'mg' + i ], c, isNear );
				putLOD( 'cypNear' + i, 'cypFar' + i, c.cell[ 'cyp' + i ], c, isNear );

			}
			for ( let i = 0; i < 2; i ++ ) {

				putLOD( 'snagNear' + i, 'snagFar' + i, c.cell[ 'snag' + i ], c, isNear );
				if ( isNear ) this._take( c, L[ 'mossNear' + i ], c.cell[ 'moss' + i ] );

			}

		}
		this._writeCells( near, this.macroSet, MACRO_CELL, vx - d.offsetX, vz - d.offsetZ );
		for ( const k of macroKeys ) this._uploadLayer( L[ k ] );

	}

	_rebuildMicro( vx, vz ) {

		this._microDirty = false;
		const d = this.data, t = this.tier, L = this.layers;
		const microKeys = [
			'shrubNear0', 'shrubNear1', 'shrubNear2', 'shrubFar0', 'shrubFar1', 'shrubFar2',
			'fernNear0', 'fernNear1', 'fernNear2', 'fernFar0', 'fernFar1', 'fernFar2',
			'sedgeNear0', 'sedgeNear1', 'sedgeFar0', 'sedgeFar1',
			'reedNear0', 'reedNear1', 'reedFar0', 'reedFar1',
			'lilyNear0', 'lilyNear1', 'lilyFar0', 'lilyFar1',
			'calamites0', 'calamites1', 'knees0', 'knees1',
			'log0', 'log1', 'boulder0', 'boulder1', 'boulder2', 'boulderLod0', 'boulderLod1', 'boulderLod2', 'coconut0',
		];
		this._resetLayers( microKeys );
		const near = this._activeCells( this.microCells, MICRO_CELL, t.microRadius, this._microCX, this._microCZ, vx, vz );

		const putLOD = ( nearKey, farKey, src, c, isNear ) => {

			if ( ! src ) return;
			if ( ! ( isNear && this._take( c, L[ nearKey ], src ) ) ) this._take( c, L[ farKey ], src );

		};

		for ( const c of near ) {

			const isNear = c.dist < t.nearUnder;
			for ( let i = 0; i < 3; i ++ ) {

				putLOD( 'shrubNear' + i, 'shrubFar' + i, c.cell[ 'shrub' + i ], c, isNear );
				putLOD( 'fernNear' + i, 'fernFar' + i, c.cell[ 'fern' + i ], c, isNear );
				this._take( c, L[ 'boulder' + i ], c.cell[ 'boulder' + i ] );

			}
			for ( let i = 0; i < 2; i ++ ) {

				putLOD( 'sedgeNear' + i, 'sedgeFar' + i, c.cell[ 'sedge' + i ], c, isNear );
				putLOD( 'reedNear' + i, 'reedFar' + i, c.cell[ 'reed' + i ], c, isNear );
				putLOD( 'lilyNear' + i, 'lilyFar' + i, c.cell[ 'lily' + i ], c, isNear );
				this._take( c, L[ 'calamites' + i ], c.cell[ 'calamites' + i ] );
				this._take( c, L[ 'knees' + i ], c.cell[ 'knees' + i ] );
				this._take( c, L[ 'log' + i ], c.cell[ 'log' + i ] );

			}
			this._take( c, L.coconut0, c.cell.coconut0 );

		}
		this._writeCells( near, this.microSet, MICRO_CELL, vx - d.offsetX, vz - d.offsetZ );
		for ( const k of microKeys ) this._uploadLayer( L[ k ] );

	}

	warm( cameraPos, budgetMs = 130 ) {

		const fakeCam = { position: cameraPos, matrixWorld: { elements: [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ] } };
		this.update( 0, fakeCam, false, budgetMs );

	}

	update( dt, camera, shifting = false, budgetMs = 2.0 ) {

		const U = this.params.fields;
		U.camPos.value.copy( camera.position );
		if ( camera.matrixWorld && camera.matrixWorld.elements ) {

			const m = camera.matrixWorld.elements;
			U.camRight.value.set( m[ 0 ], m[ 1 ], m[ 2 ] ).normalize();
			U.camUp.value.set( m[ 4 ], m[ 5 ], m[ 6 ] ).normalize();

		}
		const wd = G.windDir.value;
		const ws = G.windSpeed.value;
		U.windDir.value.copy( wd );
		U.windAmt.value = Math.min( 1.4, ws / 12 );
		U.time.value = G.time.value;
		const gustSpd = 0.7 * ws + 1.5;
		this._gust.x = ( this._gust.x + wd.x * gustSpd * dt ) % 10000;
		this._gust.y = ( this._gust.y + wd.y * gustSpd * dt ) % 10000;
		U.gustOffset.value.copy( this._gust );
		U.worldOffset.value.set( this.data.offsetX, this.data.offsetZ );

		if ( shifting ) return;

		const d = this.data, t = this.tier;
		const vx = camera.position.x + d.offsetX;
		const vz = camera.position.z + d.offsetZ;
		const offsetMoved = d.offsetX !== this._ox || d.offsetZ !== this._oz;
		if ( offsetMoved ) {

			this._ox = d.offsetX;
			this._oz = d.offsetZ;
			this._macroDirty = true;
			this._microDirty = true;

		}

		// Queue macro cells
		const mcx = Math.floor( vx / MACRO_CELL ), mcz = Math.floor( vz / MACRO_CELL );
		if ( mcx !== this._macroCX || mcz !== this._macroCZ ) {

			this._macroCX = mcx;
			this._macroCZ = mcz;
			this._macroDirty = true;
			const n = Math.ceil( ( t.macroRadius + MACRO_CELL ) / MACRO_CELL );
			this.macroQueue.length = 0;
			for ( let dz = - n; dz <= n; dz ++ ) {

				for ( let dx = - n; dx <= n; dx ++ ) {

					if ( Math.hypot( dx, dz ) * MACRO_CELL > t.macroRadius + MACRO_CELL ) continue;
					const key = ( mcx + dx ) + ',' + ( mcz + dz );
					if ( ! this.macroCells.has( key ) ) this.macroQueue.push( [ mcx + dx, mcz + dz, dx * dx + dz * dz ] );

				}

			}
			this.macroQueue.sort( ( a, b ) => a[ 2 ] - b[ 2 ] );
			if ( this.macroCells.size > 1400 ) {

				for ( const key of this.macroCells.keys() ) {

					const [ x, z ] = key.split( ',' ).map( Number );
					if ( Math.abs( x - mcx ) > n + 6 || Math.abs( z - mcz ) > n + 6 ) this.macroCells.delete( key );

				}

			}

		}

		// Queue micro cells
		const ucx = Math.floor( vx / MICRO_CELL ), ucz = Math.floor( vz / MICRO_CELL );
		if ( ucx !== this._microCX || ucz !== this._microCZ ) {

			this._microCX = ucx;
			this._microCZ = ucz;
			this._microDirty = true;
			const n = Math.ceil( ( t.microRadius + MICRO_CELL ) / MICRO_CELL );
			this.microQueue.length = 0;
			for ( let dz = - n; dz <= n; dz ++ ) {

				for ( let dx = - n; dx <= n; dx ++ ) {

					if ( Math.hypot( dx, dz ) * MICRO_CELL > t.microRadius + MICRO_CELL ) continue;
					const key = ( ucx + dx ) + ',' + ( ucz + dz );
					if ( ! this.microCells.has( key ) ) this.microQueue.push( [ ucx + dx, ucz + dz, dx * dx + dz * dz ] );

				}

			}
			this.microQueue.sort( ( a, b ) => a[ 2 ] - b[ 2 ] );
			if ( this.microCells.size > 900 ) {

				for ( const key of this.microCells.keys() ) {

					const [ x, z ] = key.split( ',' ).map( Number );
					if ( Math.abs( x - ucx ) > n + 6 || Math.abs( z - ucz ) > n + 6 ) this.microCells.delete( key );

				}

			}

		}

		const t0 = performance.now();
		while ( ( this.macroQueue.length || this.microQueue.length ) && performance.now() - t0 < budgetMs ) {

			if ( this.microQueue.length ) {

				const [ cx, cz ] = this.microQueue.shift();
				const cell = this._generateMicroCell( cx, cz );
				this.microCells.set( cx + ',' + cz, cell );
				if ( ! cell.empty ) this._microDirty = true;

			}
			if ( this.macroQueue.length && performance.now() - t0 < budgetMs ) {

				const [ cx, cz ] = this.macroQueue.shift();
				const cell = this._generateMacroCell( cx, cz );
				this.macroCells.set( cx + ',' + cz, cell );
				if ( ! cell.empty ) this._macroDirty = true;

			}

		}

		this._tick = ( this._tick + 1 ) & 3;
		if ( this._macroDirty && ( ! this.macroQueue.length || this._tick === 0 || offsetMoved ) ) this._rebuildMacro( vx, vz );
		if ( this._microDirty && ( ! this.microQueue.length || this._tick === 2 || offsetMoved ) ) this._rebuildMicro( vx, vz );

	}

}
