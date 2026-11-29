// The water itself, seen from inside it: the last pass of the frame.
//
// Above the surface this is the plain presentation it replaces (exposure, filmic curve, gamma). With the eye under
// water every pixel is also seen through the water between it and the eye:
//
//   - what is seen fades with distance by the water's own absorption and scattering (Beer-Lambert), so a lake
//     goes teal and stays clear for metres, a river turns olive and closes in, a marsh is tea-brown and near;
//   - the water glows with the light scattered into the line of sight: sunlight and skylight that reached each
//     depth along it. Solved in closed form along the ray, so it is brighter looking up than down and strongly
//     forward-peaked round the sun (the bright patch overhead where the sun stands);
//   - shafts of sun stand in the water: a short march along the ray gathers light from the bright net drifting on the
//     surface, each traced back up the refracted sun ray to where it came in, and cut off where the sun's shadow
//     map says a bank or a hull stands in the way;
//   - the eye adapts as it goes down (gain), the view wavers a little, and its rim darkens as in a mask.
//
// The optics are those of the water the eye is in, handed in every frame (Freshwater.js).
import { Vector3 } from '../engine/index.js';
import { UniformBlock, FullscreenPass, shadowModule } from '../engine/webgpu.js';
const PRESENT_WGSL = /* wgsl */`
// The net of light the ripples draw on the surface, which the shafts are cut from: bright along its seams and
// brightest where two cross, so the shafts stand as curtains and columns rather than blobs; it wanders and
// breathes at the pace of the net on the bed below (FreshLight.js), as the kelp forest's shafts did with theirs.
fn uwShaftField( e: vec2f ) -> f32 {
	let t = frame.time * 0.42;
	let w = e + vec2f( sin( e.y * 0.83 + t * 0.9 ), cos( e.x * 0.71 - t * 0.8 ) ) * 0.9;
	let a = 1.0 - abs( sin( w.x * 1.05 + t * 0.6 ) );
	let b = 1.0 - abs( sin( w.y * 1.21 - t * 0.5 + sin( w.x * 0.47 ) * 1.3 ) );
	let a2 = a * a;
	let b2 = b * b;
	let breathe = 0.6 + 0.4 * sin( e.x * 0.23 + t * 0.7 ) * sin( e.y * 0.19 - t * 0.6 );
	return ( a2 * a2 * a2 + b2 * b2 * b2 ) * breathe * 3.6;
}
fn fragment( in: FSIn ) -> vec4f {
	let k = uwView.amount;
	var c = textureLoad( sceneColor, vec2i( in.pos.xy ), 0 ).rgb;
	if ( k > 0.002 ) {
		let dim = vec2f( textureDimensions( sceneColor ) );
		// the whole view wavers a little, as through moving water
		let wob = vec2f( sin( in.uv.y * 31.0 + frame.time * 1.3 ), cos( in.uv.x * 27.0 + frame.time * 1.1 ) ) * ( 0.0012 * k );
		let suv = clamp( in.uv + wob, vec2f( 0.0 ), vec2f( 1.0 ) );
		let spx = vec2i( clamp( suv * dim, vec2f( 0.0 ), dim - 1.0 ) );
		let seen = textureLoad( sceneColor, spx, 0 ).rgb;
		let d = textureLoad( sceneDepth, spx, 0 );
		let V = viewRay( suv );
		var dist = 400.0;
		if ( d > 0.0 ) { dist = distance( worldFromDepth( suv, d ), frame.cameraPos ); }
		let sigT = uwView.sigA + uwView.sigS;
		// how fast daylight dies with depth (the diffuse attenuation): absorption, and a part of the scattering
		let Kd = uwView.sigA + uwView.sigS * 0.35;
		let camD = max( uwView.camDepth, 0.0 );
		// the water ends at the surface: beyond it the line of sight is in air
		var reach = dist;
		if ( V.y > 0.002 ) { reach = min( reach, camD / V.y + 0.02 ); }
		// light scattered into the line of sight. At a point t along it the depth is camD - V.y t and the daylight
		// there E0 exp( -Kd depth ); it reaches the eye through exp( -sigT t ). The integral over t in closed form:
		let Ls = refract( - frame.sunDir, vec3f( 0.0, 1.0, 0.0 ), 1.0 / 1.333 );   // the sun's way down through the water
		let sunUp = max( frame.sunDir.y, 0.0 );
		let sunE = frame.sunColor * ( sunUp * 0.9 );
		let skyE = frame.skyIrradiance * PI;
		// scattering in water throws light mostly forward: bright looking up the sun's ray, dim looking down it
		let g = 0.72;
		let hg = ( 1.0 - g * g ) / ( 4.0 * PI * pow( max( 1.0 + g * g - 2.0 * g * dot( V, - Ls ), 1e-3 ), 1.5 ) );
		let iso = 1.0 / ( 4.0 * PI );
		let a = max( sigT - Kd * V.y, vec3f( 0.02 ) );
		let column = exp( - Kd * camD ) * ( vec3f( 1.0 ) - exp( - a * reach ) ) / a;
		var scat = uwView.sigS * column * ( skyE * iso + sunE * ( iso * 0.5 + hg * 0.5 ) ) * uwView.glow;
		// shafts of sun standing in the water
		if ( uwView.shafts > 0.0 && sunUp > 0.05 ) {
			let n = i32( uwView.steps );
			let dt = min( reach, 16.0 ) / f32( n );
			let jit = interleavedGradientNoise( in.pos.xy );
			let fall = max( - Ls.y, 0.2 );
			var beam = vec3f( 0.0 );
			for ( var i = 0; i < n; i++ ) {
				let t = ( f32( i ) + jit ) * dt;
				let z = camD - V.y * t;                          // how deep this point of the line of sight lies
				if ( z > 0.0 ) {
					let P = frame.cameraPos + V * t;
					// where its sunlight came in through the surface
					let e = P.xz - Ls.xz * ( z / fall );
					let lit = sunShadowHard( vec3f( e.x, P.y + z + 0.05, e.y ) );
					beam += exp( - Kd * ( z / fall ) - sigT * t ) * ( uwShaftField( e * 0.85 ) * lit * dt );
				}
			}
			scat += sunE * uwView.sigS * beam * ( ( hg * 0.7 + iso * 0.3 ) * uwView.shafts * uwView.glow );
		}
		c = mix( c, ( seen * exp( - sigT * reach ) + scat ) * uwView.gain, k );
	}
	c *= frame.exposure;
	c = clamp( ( c * ( 2.51 * c + 0.03 ) ) / ( c * ( 2.43 * c + 0.59 ) + 0.14 ), vec3f( 0.0 ), vec3f( 1.0 ) );
	// the rim of the view darkens under water, as in a mask
	c *= 1.0 - k * 0.38 * smoothstep( 0.42, 0.9, distance( in.uv, vec2f( 0.5 ) ) );
	return vec4f( pow( c, vec3f( 1.0 / 2.2 ) ), 1.0 );
}
`;
export class UnderwaterView {
	// steps: how many points along each line of sight the shafts are gathered from
	constructor( { sceneRenderer, steps = 14 } ) {
		this.params = new UniformBlock( 'UwView', {
			sigA: [ 'vec3f', new Vector3( 0.42, 0.075, 0.035 ) ], // absorption, per metre
			amount: [ 'f32', 0 ], // 0 above water, 1 under it
			sigS: [ 'vec3f', new Vector3( 0.012, 0.018, 0.024 ) ], // scattering, per metre
			camDepth: [ 'f32', 0 ], // metres of water over the eye
			glow: [ 'f32', 3 ], // how much brighter than single scattering alone the water glows
			shafts: [ 'f32', 1.3 ],
			gain: [ 'f32', 1 ], // the eye's adaptation
			steps: [ 'f32', steps ],
		}, { label: 'underwater view' } );
		this.present = new FullscreenPass( {
			label: 'present',
			colorFormats: [ navigator.gpu.getPreferredCanvasFormat() ],
			modules: [ shadowModule ],
			bindings: {
				uwView: { uniform: this.params },
				sceneColor: { texture: () => sceneRenderer.sceneRT.texture },
				sceneDepth: { texture: () => sceneRenderer.sceneRT.depthTexture },
			},
			code: PRESENT_WGSL,
		} );
		this.amount = 0;
		this.gain = 1;
	}
	// under: the eye is below the surface. depth: metres of water over it. sigA, sigS: [ r, g, b ] per metre.
	update( dt, { under, depth, sigA, sigS, glow, shafts } ) {
		const F = this.params.fields;
		// going under and coming up are quick, not instant: the surface washes over the eye
		this.amount += ( ( under ? 1 : 0 ) - this.amount ) * ( 1 - Math.exp( - dt * 14 ) );
		if ( this.amount < 0.001 && ! under ) this.amount = 0;
		F.amount.value = this.amount;
		F.sigA.value.set( sigA[ 0 ], sigA[ 1 ], sigA[ 2 ] );
		F.sigS.value.set( sigS[ 0 ], sigS[ 1 ], sigS[ 2 ] );
		F.camDepth.value = depth;
		F.glow.value = glow;
		F.shafts.value = shafts;
		// the eye opens as the light goes: by the daylight left at this depth, slowly
		let left = 0;
		const lum = [ 0.2126, 0.7152, 0.0722 ];
		for ( let i = 0; i < 3; i ++ ) left += lum[ i ] * Math.exp( - ( sigA[ i ] + sigS[ i ] * 0.35 ) * depth );
		const want = under ? Math.min( 3.4, Math.max( 1, Math.pow( Math.max( left, 1e-4 ), - 0.55 ) ) ) : 1;
		this.gain += ( want - this.gain ) * ( 1 - Math.exp( - dt * 1.6 ) );
		F.gain.value = this.gain;
	}
}
