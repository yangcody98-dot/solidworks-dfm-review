# How the manufacturing checks work

[Project overview](../README.md) · [Review a part](../solidworks-addin/USER-GUIDE.md)

## Tool access

Open CASCADE reads one solid at a time. The engine builds a triangle mesh and a bounding volume hierarchy. The approach vector points from the target toward the exterior of the part.

For each straight approach, the engine transforms triangles into tool coordinates. It clips triangles to the start plane of each tool section and measures the minimum distance of the projected area from the tool axis. A ball end mill also uses a sphere-to-triangle distance test. This checks the path from outside the body to the sampled point.

**General · sample tools** tries sample mill diameters of 6, 3, 2 and 0.8 mm. Bores use a flat-ended envelope of the same diameter, excluding the drill point. By default, the shank matches the cutter diameter and the cylindrical holder diameter is the larger of 20 mm and the cutter diameter plus 4 mm. The search considers applicable principal axes, 20 inclined directions and the local surface normal. If the initial poses are blocked, the search can try 60% more stickout. It can stop at the first clear pose. Different points may require different setups.

**Shop · specified limits** checks the entered limits. If only the shank or holder interferes, the engine may test a matching shank diameter, a longer stickout in whole millimeters or another approach. The comparison uses a new local sweep. It keeps the original inputs and verdict. Confirm tool availability and rigidity with the shop.

## First interference

The search repeatedly bisects the approach and tests the path from outside the body to each trial position. This retains an early collision even if the tool subsequently clears the obstacle. Refinement stops after 28 iterations or when the axial interval reaches 0.005 mm. This interval describes the numerical search. The accuracy of the result also depends on the mesh and surface samples.

The engine evaluates up to 180 targets per solid and refines up to 36 blocked locations, prioritizing one per affected face. If it reaches a time or intersection limit, it keeps completed checks. **First hit** marks the first detected overlap above the mesh tolerance. **Interference** alone marks a known overlap without locating the earliest one.

For a rectangular pocket, the check samples the center and four points near the corners. A clear center can coexist with blocked corners. The simulation excludes stock removal, complete machining paths, workholding, continuous multi-axis motion, cutting forces and vibration.

## Sheet metal

For a constant-thickness part with one cylindrical bend and two rectangular flanges, the engine uses the [SOLIDWORKS K-factor formula](https://help.solidworks.com/2026/english/SolidWorks/sldworks/c_K_Factor.htm) to estimate bend allowance. The default K-factor is 0.4 and the sample V opening is eight times the thickness. Replace both with shop data for the actual material and tooling.

The model assumes symmetric bending at constant neutral-axis length. It projects the outer edges of the flanges at intervals of up to 2°. The half-opening must exceed the largest projected half-span of the bend and remain below the smallest reach of the short flange. The displayed interval covers geometric support only. Verify local contact near holes, die shoulder radii, springback, forming limits and bend sequence separately.

## Reporting an unexpected result

Record the material, process, tool dimensions, approach and face IDs. Reproduce the issue with a minimal synthetic model before sharing it. Remove sensitive files, mesh data and shop notes from public reports.
