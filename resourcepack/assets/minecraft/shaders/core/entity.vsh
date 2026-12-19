#version 330
#extension GL_ARB_separate_shader_objects : require

// Vanilla 26.3 entity.vsh plus the Dungeon Quest player rig decode.
//
// Rig parts are item displays holding a player head. Each part is pushed
// down by 1024 * k blocks with its display translation, where k is the part
// number (1 torso, 2 right arm, 3 left arm, 4 right leg, 5 left leg, and 6
// for the head, which is drawn as part 0). Position is camera-relative, so a vertex more than 512 blocks
// below the camera can only be a rig part: read k back from its height, move
// the vertex back up, and pass k to the fragment shader inside the texture
// coordinate (u + 2k). entity.fsh then maps the head texture onto the
// matching body part of the skin, and hides your own rig in first person,
// except its arms.
// Nothing unmarked is clipped: players hide their own bodies with
// Invisibility (see hidePlayerBody in src/rig/rig.tc).

#if defined(PER_FACE_LIGHTING) || !defined(NO_CARDINAL_LIGHTING)
#include <minecraft:light.glsl>
#endif
#include <minecraft:fog.glsl>
#include <minecraft:dynamictransforms.glsl>
#include <minecraft:projection.glsl>
#include <minecraft:sample_lightmap.glsl>

layout(location = 0) in vec3 Position;
layout(location = 1) in vec4 Color;
layout(location = 2) in vec2 UV0;
layout(location = 3) in ivec2 UV1;
layout(location = 4) in ivec2 UV2;
layout(location = 5) in vec3 Normal;

#if !defined(NO_OVERLAY) && !defined(OIT_ALPHA_ONLY)
uniform sampler2D Sampler1;
#endif

#if !defined(EMISSIVE) && !defined(OIT_ALPHA_ONLY)
uniform sampler2D Sampler2;
#endif

layout(location = 0) out float sphericalVertexDistance;
layout(location = 1) out float cylindricalVertexDistance;

#ifdef PER_FACE_LIGHTING
layout(location = 2) out vec4 vertexPerFaceColorBack;
layout(location = 3) out vec4 vertexPerFaceColorFront;
#else
layout(location = 2) out vec4 vertexColor;
#endif

#ifndef EMISSIVE
layout(location = 4) out vec4 lightMapColor;
#endif

#ifndef NO_OVERLAY
layout(location = 5) out vec4 overlayColor;
#endif

layout(location = 6) out vec2 texCoord0;
#ifdef GLINT
layout(location = 7) out vec2 texCoordGlint;
#endif
// camera-relative position of a vertex; w = 1 for a rig part, 2 for anything
// else in the world (perspective view), 0 in the GUI (entity.fsh)
layout(location = 8) out vec4 rigView;

// the inventory body's texture size (GUI pixels) and depth step (blocks);
// tools/gen_body_item.py checks these
const float BODY_W = 30.0;
const float BODY_H = 58.0;
const float BODY_STEP = 1.5;

void main() {
    vec3 pos = Position;
    float rigPart = 0.0;
    // perspective projection only (not GUI), and far below the camera
    if (ProjMat[2][3] != 0.0 && Position.y < -512.0) {
        rigPart = floor((512.0 - Position.y) / 1024.0);
        pos.y += 1024.0 * rigPart;
    }
    rigView = vec4(pos, rigPart > 0.0 ? 1.0 : 0.0);
    // The inventory body (dq:body, tools/gen_body_item.py): six player heads
    // drawn as one oversized GUI item, into a texture of its own that is
    // BODY_W x BODY_H GUI pixels (times the GUI scale), with an orthographic
    // camera from -1000 to 1000 deep. Part k is pushed BODY_STEP * k blocks
    // away from the camera: read k back and move the part back. Only that
    // texture shape, at that depth range, is looked at.
    // (2000 deep: m22 is 2/2000, or 1/2000 with a 0..1 depth range)
    float depthScale = abs(ProjMat[2][2]) * 2000.0;
    if (ProjMat[3][3] == 1.0 && (abs(depthScale - 2.0) < 1e-3 || abs(depthScale - 1.0) < 1e-3)
            && abs(ProjMat[0][0] / abs(ProjMat[1][1]) - BODY_H / BODY_W) < 1e-3) {
        float texWidth = 2.0 / ProjMat[0][0];
        float step = BODY_STEP * 16.0 * texWidth / BODY_W;
        float k = floor(abs(Position.z) / step + 0.5);
        if (k >= 1.0 && k <= 6.0) {
            rigPart = k;
            pos.z -= sign(Position.z) * k * step;
        }
    }
    // the head comes as part 6 so it can be found too; it's drawn as part 0
    if (rigPart == 6.0) {
        rigPart = 0.0;
    }

    gl_Position = ProjMat * ModelViewMat * vec4(pos, 1.0);

    sphericalVertexDistance = fog_spherical_distance(pos);
    cylindricalVertexDistance = fog_cylindrical_distance(pos);

#ifdef PER_FACE_LIGHTING
    vec2 light = minecraft_compute_light(Light0_Direction, Light1_Direction, Normal);
    vertexPerFaceColorBack = minecraft_mix_light_separate(-light, Color);
    vertexPerFaceColorFront = minecraft_mix_light_separate(light, Color);
#elif defined(NO_CARDINAL_LIGHTING)
    vertexColor = Color;
#else
    vertexColor = minecraft_mix_light(Light0_Direction, Light1_Direction, Normal, Color);
#endif

#if !defined(EMISSIVE) && !defined(OIT_ALPHA_ONLY)
    lightMapColor = sample_lightmap(Sampler2, UV2);
#endif

#if !defined(NO_OVERLAY) && !defined(OIT_ALPHA_ONLY)
    overlayColor = texelFetch(Sampler1, UV1, 0);
#endif

    texCoord0 = UV0;

#ifdef APPLY_TEXTURE_MATRIX
    texCoord0 = (TextureMat * vec4(UV0, 0.0, 1.0)).xy;
#endif

#ifdef GLINT
    texCoordGlint = (TextureMat * vec4(UV0, 0.0, 1.0)).xy;
#endif

    texCoord0.x += 2.0 * rigPart;
}
