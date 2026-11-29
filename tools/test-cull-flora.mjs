// Regression test (no GPU): IslandFlora's buffers after culling hold exactly the instances the original loop put there
// (same layers, same overflow), spans tile them, shadow tails mirror the near layers.  node tools/test-cull-flora.mjs
globalThis.window = globalThis.window || { matchMedia: () => ( { matches: false } ), devicePixelRatio: 1, addEventListener() {} };
const REC = 12;
let seed = 99; const rnd = () => ( seed = ( seed * 1664525 + 1013904223 ) >>> 0 ) / 4294967296;
let IslandFlora, CellCull, PerspectiveCamera, Matrix4, Vector4;
try {
	( { IslandFlora } = await import( '../src/isle/vegetation/IslandFlora.js' ) );
	CellCull = await import( '../src/isle/vegetation/CellCull.js' );
	( { PerspectiveCamera } = await import( '../src/isle/engine/scene/Camera.js' ) );
	( { Matrix4, Vector4 } = await import( '../src/isle/engine/math/index.js' ) );
} catch ( e ) { console.log( 'IMPORT FAILED:', String( e && e.message ).slice( 0, 300 ) ); process.exit( 0 ); }

const mkLayer = ( cap, tail, set ) => ( { data: new Float32Array( ( cap + tail ) * REC ), capacity: cap, room: cap + tail, mesh: { visible: false }, geometry: { instanceCount: 0 }, buffer: { updateRanges: [], needsUpdate: false }, n: 0, w: 0, tailN: 0, spans: [], tailSpans: [], runs: [], cells: set, twin: null, lodOf: null, gap: 2 } );
const block = ( n ) => { const a = new Float32Array( n * REC ); for ( let i = 0; i < n; i ++ ) { a[ i * REC ] = rnd() * 64; a[ i * REC + 1 ] = rnd() * 8; a[ i * REC + 2 ] = rnd() * 64; a[ i * REC + 3 ] = 0.7 + rnd() * 0.8; a[ i * REC + 7 ] = 1; a[ i * REC + 8 ] = rnd(); a[ i * REC + 11 ] = 0.7 + rnd() * 0.8; } return a; };
const sortRecs = ( data, n ) => { const r = []; for ( let i = 0; i < n; i ++ ) r.push( Array.from( data.subarray( i * REC, i * REC + REC ) ).join( ',' ) ); return r.sort(); };

function run( kind ) {
	const macro = kind === 'macro';
	const CELL = macro ? 64 : 24;
	const tier = { macroRadius: 880, nearTree: 190, microRadius: 195, nearUnder: 76 };
	const f = Object.create( IslandFlora.prototype );
	f.data = { offsetX: 4096, offsetZ: -2048 };
	f.tier = tier;
	f.cull = new CellCull.ViewCull();
	f.macroSet = new CellCull.CellSet(); f.microSet = new CellCull.CellSet();
	const set = macro ? f.macroSet : f.microSet;
	f.reach = {};
	const L = f.layers = {};
	const pairs = macro
		? [ [ 'palm', 4, true ], [ 'tf', 3, true ], [ 'bl', 3, true ], [ 'ban', 3, true ], [ 'mg', 3, true ], [ 'cyp', 3, true ], [ 'snag', 2, false ] ]
		: [ [ 'shrub', 3, true ], [ 'fern', 3, false ], [ 'sedge', 2, false ], [ 'reed', 2, false ], [ 'lily', 2, false ] ];
	const srcKeys = [];
	for ( const [ name, count, twin ] of pairs ) for ( let i = 0; i < count; i ++ ) {
		const nearCap = 60 + Math.floor( rnd() * 60 ), farCap = macro ? 500 : 180; // tight: the near layers overflow into the far ones, and some far ones fill up
		const near = L[ name + 'Near' + i ] = mkLayer( nearCap, 0, set ), far = L[ name + 'Far' + i ] = mkLayer( farCap, twin ? nearCap : 0, set );
		if ( twin ) { near.twin = far; far.lodOf = near; }
		srcKeys.push( name + i ); f.reach[ name + i ] = 9;
	}
	const singles = macro ? [ 'mossNear0', 'mossNear1' ] : [ 'calamites0', 'calamites1', 'knees0', 'knees1', 'log0', 'log1', 'boulder0', 'boulder1', 'boulder2', 'coconut0' ];
	for ( const k of singles ) { L[ k ] = mkLayer( 70, 0, set ); const sk = k.replace( 'Near', '' ); srcKeys.push( sk ); f.reach[ sk ] = 3; }
	if ( ! macro ) for ( let i = 0; i < 3; i ++ ) { const far = L[ 'boulderLod' + i ] = mkLayer( 0, 70, set ); L[ 'boulder' + i ].twin = far; far.lodOf = L[ 'boulder' + i ]; }
	// the cells round the eye
	const cells = new Map();
	const eyeV = { x: 4096 + 13.7, z: -2048 - 21.3 }; // virtual position of the eye
	const ccx = Math.floor( eyeV.x / CELL ), ccz = Math.floor( eyeV.z / CELL );
	const R = Math.ceil( ( ( macro ? tier.macroRadius : tier.microRadius ) + CELL ) / CELL );
	for ( let dz = - R - 1; dz <= R + 1; dz ++ ) for ( let dx = - R - 1; dx <= R + 1; dx ++ ) {
		if ( rnd() < 0.2 ) { cells.set( ( ccx + dx ) + ',' + ( ccz + dz ), { empty: true } ); continue; }
		const cell = { empty: false };
		for ( const k of srcKeys ) cell[ k ] = rnd() < 0.45 ? block( 1 + Math.floor( rnd() * ( macro ? 5 : 4 ) ) ) : null;
		cells.set( ( ccx + dx ) + ',' + ( ccz + dz ), cell );
	}
	if ( macro ) { f.macroCells = cells; f._macroCX = ccx; f._macroCZ = ccz; } else { f.microCells = cells; f._microCX = ccx; f._microCZ = ccz; }

	// ---- the ORIGINAL algorithm (as the repository had it), for comparison
	const want = {}; for ( const k in L ) want[ k ] = [];
	const cnt = {}; for ( const k in L ) cnt[ k ] = 0;
	const oldPut = ( key, src, bx, bz ) => { if ( ! src ) return true; const c = src.length / REC; if ( cnt[ key ] + c > L[ key ].capacity ) return false; cnt[ key ] += c; for ( let i = 0; i < c; i ++ ) { const r = Array.from( src.subarray( i * REC, i * REC + REC ) ); const a = new Float32Array( r ); a[ 0 ] += bx; a[ 2 ] += bz; want[ key ].push( Array.from( a ).join( ',' ) ); } return true; };
	const oldLOD = ( nk, fk, src, bx, bz, isNear ) => { if ( ! src ) return; if ( ! ( isNear && oldPut( nk, src, bx, bz ) ) ) oldPut( fk, src, bx, bz ); };
	const radius = macro ? tier.macroRadius : tier.microRadius;
	const act = [];
	for ( let dz = - R; dz <= R; dz ++ ) for ( let dx = - R; dx <= R; dx ++ ) { const cx = ccx + dx, cz = ccz + dz; const cell = cells.get( cx + ',' + cz ); if ( ! cell || cell.empty ) continue; const dist = Math.hypot( ( cx + 0.5 ) * CELL - eyeV.x, ( cz + 0.5 ) * CELL - eyeV.z ); if ( dist > radius + CELL * 0.75 ) continue; act.push( { cell, dist, bx: cx * CELL - f.data.offsetX, bz: cz * CELL - f.data.offsetZ } ); }
	act.sort( ( a, b ) => a.dist - b.dist );
	for ( const c of act ) {
		if ( macro ) {
			const isNear = c.dist < tier.nearTree;
			for ( let i = 0; i < 4; i ++ ) oldLOD( 'palmNear' + i, 'palmFar' + i, c.cell[ 'palm' + i ], c.bx, c.bz, isNear );
			for ( let i = 0; i < 3; i ++ ) for ( const s of [ 'tf', 'bl', 'ban', 'mg', 'cyp' ] ) oldLOD( s + 'Near' + i, s + 'Far' + i, c.cell[ s + i ], c.bx, c.bz, isNear );
			for ( let i = 0; i < 2; i ++ ) { oldLOD( 'snagNear' + i, 'snagFar' + i, c.cell[ 'snag' + i ], c.bx, c.bz, isNear ); if ( isNear ) oldPut( 'mossNear' + i, c.cell[ 'moss' + i ], c.bx, c.bz ); }
		} else {
			const isNear = c.dist < tier.nearUnder;
			for ( let i = 0; i < 3; i ++ ) { oldLOD( 'shrubNear' + i, 'shrubFar' + i, c.cell[ 'shrub' + i ], c.bx, c.bz, isNear ); oldLOD( 'fernNear' + i, 'fernFar' + i, c.cell[ 'fern' + i ], c.bx, c.bz, isNear ); oldPut( 'boulder' + i, c.cell[ 'boulder' + i ], c.bx, c.bz ); }
			for ( let i = 0; i < 2; i ++ ) { for ( const s of [ 'sedge', 'reed', 'lily' ] ) oldLOD( s + 'Near' + i, s + 'Far' + i, c.cell[ s + i ], c.bx, c.bz, isNear ); oldPut( 'calamites' + i, c.cell[ 'calamites' + i ], c.bx, c.bz ); oldPut( 'knees' + i, c.cell[ 'knees' + i ], c.bx, c.bz ); oldPut( 'log' + i, c.cell[ 'log' + i ], c.bx, c.bz ); }
			oldPut( 'coconut0', c.cell.coconut0, c.bx, c.bz );
		}
	}

	// ---- the patched code
	if ( macro ) f._rebuildMacro( eyeV.x, eyeV.z ); else f._rebuildMicro( eyeV.x, eyeV.z );

	let bad = 0, spilled = 0, dropped = 0, total = 0, tails = 0;
	for ( const k in L ) {
		const l = L[ k ];
		total += l.n;
		if ( l.n !== cnt[ k ] || l.w !== l.n ) { bad ++; console.log( '  count mismatch', k, l.n, cnt[ k ], l.w ); continue; }
		if ( sortRecs( l.data, l.n ).join( '|' ) !== want[ k ].slice().sort().join( '|' ) ) { bad ++; console.log( '  CONTENT differs', k ); }
		let at = 0; for ( let i = 0; i < l.spans.length; i += 3 ) { if ( l.spans[ i + 1 ] !== at ) { bad ++; console.log( '  span gap', k ); break; } at += l.spans[ i + 2 ]; }
		if ( at !== l.n ) { bad ++; console.log( '  spans do not tile', k, at, l.n ); }
		if ( l.lodOf ) { tails += l.tailN; if ( l.tailN !== l.lodOf.n ) { bad ++; console.log( '  tail size', k, l.tailN, l.lodOf.n ); } else if ( sortRecs( l.data.subarray( l.n * REC ), l.tailN ).join( '|' ) !== sortRecs( l.lodOf.data, l.lodOf.n ).join( '|' ) ) { bad ++; console.log( '  TAIL differs', k ); }
			let t = l.n; for ( let i = 0; i < l.tailSpans.length; i += 3 ) { if ( l.tailSpans[ i + 1 ] !== t ) { bad ++; console.log( '  tail span gap', k ); break; } t += l.tailSpans[ i + 2 ]; } }
		if ( l.geometry.instanceCount !== l.n || l.mesh.visible !== ( l.n + l.tailN > 0 ) ) { bad ++; console.log( '  upload state', k ); }
		if ( l.n + l.tailN > 0 && ( l.buffer.updateRanges.length !== 1 || l.buffer.updateRanges[ 0 ].count !== ( l.n + l.tailN ) * REC ) ) { bad ++; console.log( '  update range', k ); }
		if ( /Far/.test( k ) && l.n === l.capacity ) spilled ++;
	}
	// ---- per-pass runs with a real camera: nothing whose root is in view may be left out
	let missed = 0, drawn = 0, inView = 0;
	for ( let step = 0; step < 24; step ++ ) {
		const cam = new PerspectiveCamera( 60, step % 2 ? 0.46 : 1.78, 0.1, 5000 );
		cam.position.set( eyeV.x - f.data.offsetX, 3, eyeV.z - f.data.offsetZ );
		cam.rotation.set( step % 3 === 0 ? -0.5 : -0.05, step / 24 * Math.PI * 2, 0, 'YXZ' );
		cam.updateMatrixWorld( true ); cam.updateProjectionMatrix(); cam.matrixWorldInverse.copy( cam.matrixWorld ).invert();
		const vp = new Matrix4().multiplyMatrices( cam.projectionMatrix, cam.matrixWorldInverse );
		for ( const k in L ) {
			const l = L[ k ]; const runs = f._runs( l, cam ); const on = new Uint8Array( l.n );
			for ( let r = 0; r < runs.length; r += 2 ) { if ( runs[ r ] + runs[ r + 1 ] > l.n ) { missed ++; console.log( '  run past the layer', k ); } for ( let i = runs[ r ]; i < runs[ r ] + runs[ r + 1 ]; i ++ ) on[ i ] = 1; }
			for ( let i = 0; i < l.n; i ++ ) { if ( on[ i ] ) drawn ++; const v = new Vector4( l.data[ i * REC ], l.data[ i * REC + 1 ], l.data[ i * REC + 2 ], 1 ).applyMatrix4( vp ); if ( v.w > 0 && Math.abs( v.x ) <= v.w && Math.abs( v.y ) <= v.w && v.z >= 0 && v.z <= v.w ) { inView ++; if ( ! on[ i ] ) missed ++; } }
		}
	}
	// shadow cameras: near layers with a twin hand the last cascade to it
	const sh = ( i ) => ( { isShadowCamera: true, cascadeIndex: i, cascadeCount: 3, projectionMatrix: new Matrix4(), matrixWorldInverse: new Matrix4() } ); // identity: a box round the origin
	let lodOK = true;
	for ( const k in L ) { const l = L[ k ]; const r0 = f._runs( l, sh( 0 ) ), r2 = f._runs( l, sh( 2 ) ); if ( l.lodOf && r0.length ) lodOK = false; if ( l.twin && r2.length ) lodOK = false; if ( l.lodOf ) for ( let r = 0; r < r2.length; r += 2 ) if ( r2[ r ] < l.n ) lodOK = false; }
	console.log( kind.padEnd( 6 ), 'layers', Object.keys( L ).length, '| instances', total, '| far layers filled to capacity', spilled, '| shadow-tail instances', tails, '| drawn', ( 100 * drawn / ( total * 24 ) ).toFixed( 1 ) + '%', '| in view', ( 100 * inView / ( total * 24 ) ).toFixed( 1 ) + '%', '| MISSED', missed, '| cascade LOD routing', lodOK ? 'ok' : 'WRONG', '|', bad ? 'FAILURES ' + bad : 'identical to the original' );
}
run( 'macro' ); run( 'micro' );
