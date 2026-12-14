# Review a part in SOLIDWORKS

Use the right task pane to find features that may need a different tool, setup or design. The add-in reviews the active part. Open an individual part document if you are working in an assembly or drawing.

## Run the first check

1. In **Tools → Add-Ins**, enable the Zhiqian add-in. Open the green checkmark tab on the right and select **English** in the upper-right corner.
2. Choose **CNC machining** or **Sheet metal**, then select the material.
3. For CNC, start with **General · sample tools** if you have no shop data. If the shop supplied tooling limits, open **Advanced settings** and choose **Shop · specified limits**.
4. Select **Check active part**. For multiple bodies, use **Check selected** or **Check all bodies**. Run separate batches for different materials or setups. Each body has its own result.
5. In **Review**, select a red face or use the arrows below the model. Read the measured dimension and suggested change. Use **Isolate** to see an obscured area and **Show part** to restore the full view.

Red highlighting stays in the add-in's 3D view. It leaves the SOLIDWORKS model unchanged. **Findings** lists the other checks and items that need manual review. **More** includes the review scope and shop checklist. Recheck after changing the part, configuration, material or tooling.

## Decide what to do next

| Result | Next step |
| --- | --- |
| **Tool interference** or **Tool diameter conflict** | Identify which tool section is blocked. Confirm the tool dimensions and approach, then test another setup. |
| **Sample tools blocked** or **Machining risks** | Ask the shop about available tools, access and workholding before changing the design. |
| **Check forming or cutting** | Review the bend radius, hole clearances and support with the fabricator. |
| **Needs review** | Inspect coverage and missing inputs. Arrange manual checks for any untested regions. |
| **Looks feasible** or **Sheet metal looks feasible** | The sampled checks found no blocking issue. Confirm the process, tolerances and finish with the shop. |

## CNC example — a deep pocket

A 3 mm end mill fits through a 4 mm opening, but its holder may still hit the rim. To reproduce the example in the local browser, choose **Try a sample → Deep rectangular pocket**. The floor is 26 mm below the opening. Select **CNC machining** and **Shop · specified limits**, then use these example inputs and select **Run check**.

| Approach | Minimum tool diameter | Maximum stickout | Flute length | Shank diameter | Holder diameter |
| --- | --- | --- | --- | --- | --- |
| +Z | 3 mm | 10 mm | 8 mm | 3 mm | 20 mm |

1. Open **Simulation** and choose the pocket floor sample. Select **Play approach** or move the slider.
2. **First hit** shows the earliest detected overlap beyond the mesh tolerance. **Interference** alone identifies a collision whose first position was not refined.
3. With 10 mm of stickout, the holder stops about 16 mm above the floor. When **Compare** is available, inspect the recalculated pose at the same point. In this example, 27 mm of stickout clears that point.
4. Check the other sampled points. Ask the shop to confirm tool rigidity and holder clearance before changing stickout. The trial leaves the original settings and verdict in place.

In shop mode, enter the minimum cutter diameter, maximum stickout, approach direction and any known flute length, shank diameter and holder diameter. Blank optional fields use example values. Bore checks use the bore diameter. Through-hole depth comes from the axial length of the cylindrical wall. Preserve the through-hole function when discussing a drilling plan.

The overlap estimate describes the local tool envelope. It cannot tell you how much material to remove from the design. Verify the complete toolpath, stock, clamps, machine travel, chip removal and rigidity in the planned process.

## Sheet metal example — a hole near a bend

Select **Sheet metal** and review the detected thickness, inside radius and hole clearance. For a single cylindrical bend with two rectangular flanges, open **Simulation** and select **Play bend**. Watch whether the short flange loses support at either die shoulder.

In the browser, choose **Try a sample → Hole near bend**. With the default K-factor of 0.4 and a 16 mm opening, the model flags a hole near the bend but the flange stays supported. In **Bend settings**, change only the V-die opening to 56 mm and run the check again. The first sampled loss of support is near 72°. The hole warning remains in both runs.

These values illustrate the sample geometry. For your own part, replace the default K-factor and V-die opening of eight times the sheet thickness with shop data when available. The suggested opening range describes geometric support only. Verify the flat pattern, bend order, tooling clearance, springback and tonnage separately.

## Estimate and share

- **Cost** lets you change the CNC quantity and rates. The estimate is in CNY and excludes special processes, tax and shipping. Obtain a separate sheet metal quote for cutting, bending and finishing.
- Export JSON or print a report. Review the selected bodies and shop notes first. Reports may include file names, dimensions and mesh data.
- Use the upper-right language button to switch between English and Simplified Chinese. Your results, selection, settings, estimate and notes stay in place. The task pane remembers your choice locally.
