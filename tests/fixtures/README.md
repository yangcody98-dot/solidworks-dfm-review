# Synthetic CAD regression fixtures

`sw-native-sheet.step` is a synthetic part created for this project's SolidWorks
2025 integration QA on 2026-10-16, then exported through the add-in's STEP snapshot
path. It is a 2 mm plate with a 1 mm circular through-hole. SolidWorks exports
the hole wall as two half-cylinder faces. It contains no customer geometry.

Keep the native STEP topology: unifying its faces would remove the exporter
regression being tested. Tests assert actual thickness, diameter, a single hole,
and both original wall face IDs. Test fixtures are not runtime package assets.

`sw-native-cnc.step` was generated through the same local SolidWorks 2025 QA
snapshot path on 2026-10-16. It is a 60 × 40 × 24 mm block with a 1 mm through-hole,
whose wall is exported as two half-cylinder faces. It contains no customer
geometry. CNC tests assert diameter 1 mm, axial length 24 mm, depth/diameter 24,
one hole and a depth-ratio warning mapped to both original wall faces.
