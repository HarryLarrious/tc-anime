#version 330
#extension GL_ARB_separate_shader_objects : require

// Vanilla 26.3 entity.fsh plus the Dungeon Quest player rig remap.
//
// entity.vsh hands rig parts over with u + 2k (k = part number). Each
// fragment of the head cube lies inside exactly one 8x8 face of the head
// texture, so the face is known from the texel alone. Its position inside
// that face is then moved to the same place inside the matching face of the
// body part (both cubes use the same face layout, so the orientation and the
// top/bottom flips carry over).

#ifdef GLINT
#include <minecraft:globals.glsl>
#endif
#include <minecraft:fog.glsl>
#include <minecraft:dynamictransforms.glsl>
#include <minecraft:oit.glsl>

uniform sampler2D Sampler0;

#ifdef DISSOLVE
uniform sampler2D DissolveMaskSampler;
#endif

#ifdef GLINT
uniform sampler2D GlintSampler;
#endif

layout(location = 0) in float sphericalVertexDistance;
layout(location = 1) in float cylindricalVertexDistance;
#ifdef PER_FACE_LIGHTING
layout(location = 2) in vec4 vertexPerFaceColorBack;
layout(location = 3) in vec4 vertexPerFaceColorFront;
#else
layout(location = 2) in vec4 vertexColor;
#endif

#ifndef EMISSIVE
layout(location = 4) in vec4 lightMapColor;
#endif

#ifndef NO_OVERLAY
layout(location = 5) in vec4 overlayColor;
#endif

layout(location = 6) in vec2 texCoord0;
#ifdef GLINT
layout(location = 7) in vec2 texCoordGlint;
#endif
layout(location = 8) in vec4 rigView;

#ifndef OIT_ALPHA_ONLY
layout(location = 0) out vec4 fragColor;
#endif

// Skin layout of a part: xy = inner layer offset, zw = outer layer offset.
vec4 rigOffsets(int part) {
    if (part == 1) return vec4(16.0, 16.0, 16.0, 32.0); // torso
    if (part == 2) return vec4(40.0, 16.0, 40.0, 32.0); // right arm
    if (part == 3) return vec4(32.0, 48.0, 48.0, 48.0); // left arm
    if (part == 4) return vec4( 0.0, 16.0,  0.0, 32.0); // right leg
    return vec4(16.0, 48.0, 0.0, 48.0);                 // left leg
}

// Head-texture uv (0..1) -> uv of the same spot on body part `part`.
vec2 rigRemap(vec2 uv, int part) {
    vec2 p = uv * 64.0;
    bool outer = p.x >= 32.0;
    if (outer) {
        p.x -= 32.0;
    }
    vec2 t = clamp(floor(p), vec2(0.0), vec2(31.0, 15.0));

    // which face of the 8x8x8 head this texel belongs to, and that face's origin
    int face;
    vec2 headOrigin;
    if (t.y < 8.0) {
        face = t.x < 16.0 ? 0 : 1;                  // down (top of head), up
        headOrigin = vec2(t.x < 16.0 ? 8.0 : 16.0, 0.0);
    } else {
        float col = floor(t.x / 8.0);
        face = 2 + int(col);                        // west, north, east, south
        headOrigin = vec2(8.0 * col, 8.0);
    }
    vec2 f = clamp((p - headOrigin) / 8.0, 0.0, 1.0);

    // the same face on the part: width w, height h, depth d
    float w = part == 1 ? 8.0 : 4.0;
    float h = 12.0;
    float d = 4.0;
    vec4 offs = rigOffsets(part);
    vec2 o = outer ? offs.zw : offs.xy;
    vec2 ro;
    vec2 rs;
    if (face == 0)      { ro = o + vec2(d, 0.0);             rs = vec2(w, d); }
    else if (face == 1) { ro = o + vec2(d + w, 0.0);         rs = vec2(w, d); }
    else if (face == 2) { ro = o + vec2(0.0, d);             rs = vec2(d, h); }
    else if (face == 3) { ro = o + vec2(d, d);               rs = vec2(w, h); }
    else if (face == 4) { ro = o + vec2(d + w, d);           rs = vec2(d, h); }
    else                { ro = o + vec2(2.0 * d + w, d);     rs = vec2(w, h); }

    vec2 q = clamp(ro + f * rs, ro + 0.001, ro + rs - 0.001);
    return q / 64.0;
}

vec4 calculateFinalColor(vec4 color) {
    #ifndef NO_OVERLAY
    color.rgb = mix(overlayColor.rgb, color.rgb, overlayColor.a);
    #endif

    #ifndef EMISSIVE
    color *= lightMapColor;
    #endif

    #ifdef GLINT
    vec4 glintColor = GlintAlpha * texture(GlintSampler, texCoordGlint);
    // Matches BlendFuntion.GLINT
    color.rgb += glintColor.rgb * glintColor.rgb;
    #endif

    #ifdef OIT_ACCUMULATE
    color = sampleColorForAccumulation(color);
    vec4 fogColor = vec4(FogColor.rgb * color.a, FogColor.a);
    #else
    vec4 fogColor = FogColor;
    #endif

    return apply_fog(color, sphericalVertexDistance, cylindricalVertexDistance, FogEnvironmentalStart, FogEnvironmentalEnd, FogRenderDistanceStart, FogRenderDistanceEnd, fogColor);
}

void main() {
    // Clip your own rig in first person, all but its arms (parts 2 and 3),
    // and nothing else. Only the rig's body parts can clip: they are marked by their height (pushed down
    // 1024 * part, decoded in entity.vsh as rigView.w = 1). Unmarked things,
    // the rig's sword (item shader) and every other entity, always draw.
    // In first person the camera is at your eyes, inside the rig's head,
    // with the body right below it: drop the other rig parts within 1.2 blocks of
    // the camera's vertical line, from 2.4 below to 0.6 above it. In third
    // person the camera is a few blocks away, so the rig draws as usual.
    // An NPC's rig (the blacksmith) has a marked pixel in a corner of its skin
    // that skins don't use (tools/gen_smith_models.py): it is never clipped.
    int clipPart = int(floor(texCoord0.x * 0.5));
    if (rigView.w > 0.5 && clipPart != 2 && clipPart != 3 && length(rigView.xz) < 1.2 && rigView.y > -2.4 && rigView.y < 0.6
            && distance(texelFetch(Sampler0, ivec2(0, 0), 0), vec4(1.0, 0.0, 1.0, 0.502)) > 0.05) {
        discard;
    }
    vec2 uv = texCoord0;
    if (uv.x > 1.5) {
        int part = int(floor(uv.x * 0.5));
        uv.x -= 2.0 * float(part);
        if (part <= 5 && textureSize(Sampler0, 0) == ivec2(64, 64)) {
            uv = rigRemap(uv, part);
        }
    }

    vec4 color = texture(Sampler0, uv);

    #ifdef OIT_ADDITIVE
    color.a = min(0.99, color.a);
    #endif

    #ifdef ALPHA_CUTOUT
    if (color.a < ALPHA_CUTOUT) {
        discard;
    }
    #endif

    #ifdef PER_FACE_LIGHTING
    vec4 faceVertexColor = gl_FrontFacing ? vertexPerFaceColorFront : vertexPerFaceColorBack;
    #else
    vec4 faceVertexColor = vertexColor;
    #endif

    #ifdef DISSOLVE
    if (faceVertexColor.a < texture(DissolveMaskSampler, uv).a) {
        discard;
    }
    // The dissolve effect entirely replaces translucency
    faceVertexColor.a = 1.0;
    #endif

    color *= faceVertexColor * ColorModulator;

    #ifdef GLINT
    color.a = max(color.a, GlintAlpha);
    #endif

    #ifdef OIT_ALPHA_ONLY
    executeAlphaOnlyPhase(gl_FragCoord.z, color.a);
    #else
    fragColor = calculateFinalColor(color);
    #endif
}
