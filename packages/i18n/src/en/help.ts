import type { Translation } from '../index';

/** help: English of `zh-TW/help.ts` (docs/help-plan.md). The ids a topic points to (`see`) are not translated. */
export const help: Translation = {
  'help.sectionClearance.summary': 'Offset a solid body’s planar section and extrude the resulting profile.',
  'help.sectionClearance.body': 'Choose the source solid and a datum plane or a planar model face. A signed plane offset moves the section along the plane normal. Enter the clearance, choose outward or inward, and set the extrusion end condition and result (cut, merge or new body).\n\nSpline edges use a biarc approximation. The feature reports its computed error bound. An offset that fails the clearance checks is rejected. Stop computation leaves an incomplete feature that can be retried from its panel.',
  'help.sectionClearance.keywords': 'section clearance offset biarc spline',
  'help.sectionClearance.see': 'extrude extrude-cut',
  'help.aiControl.summary': 'Use the bundled MCP server with a local AI agent to create or edit models.',
  'help.aiControl.body': 'The desktop app includes a local MCP server. You do not need Node.js to use an AI agent with 3D-Craft.\n\nStep 1: Set up your AI agent (one-time setup)\n- 1. Select Tools → AI Control.\n- 2. Enter a folder of its own in Workspace folder. The AI agent reads and writes files only in this folder. If you leave it empty, the server uses the folder it was started in, which is hard to predict, so fill it in. A folder that does not exist is created, so check the path first.\n- 3. Select Copy MCP config.\n- 4. Paste the config into your AI agent MCP file (for example, Claude Code, Codex, Antigravity, or OpenCode).\n- 5. Quit and restart your AI agent so the config takes effect.\n- 6. With the installed app, it does not matter which folder the AI agent was started in. Only the source build with a relative path depends on it, so use absolute paths.\n\nMode A: Create files in the workspace folder (default)\n- Ask your AI agent to create a part, an assembly, or a drawing.\n- The AI agent saves .3dbx, .3dba, or .3dbd files in the workspace folder.\n- Open these files in 3D-Craft to inspect or edit them.\n\nMode B: Change the open document in real time\n- 1. Ask your AI agent to run live_status to get a connection code. The code looks like a port, a hyphen, and 16 letters and digits. If the agent cannot find the tool, the setup did not take effect.\n- 2. Open a part (drawings are not supported) and close the property panel; changes are refused while you edit a sketch or a feature.\n- 3. In 3D-Craft, select Tools → AI Control, paste the connection code, and select Connect.\n- 4. Check the status bar for the connection status and batch count. Select it to open this dialog again. Ask in plain words, for example R3 on the four corners; start with one feature.\n- 5. Select Disconnect to stop the connection. If you select Close, the connection stays active; closing the AI agent also stops it.\n\nNotes (live control rules)\n- The connection code is a password. A new one is made each time the server starts; five wrong tries lock it for a minute.\n- Live control supports parts and assemblies. It does not support drawings.\n- If you open another part or assembly, the connection moves to the new file.\n- Each AI batch is one undo step. Select Undo to cancel the last batch; save the file yourself when done.\n- 3D-Craft rejects AI changes while you edit a sketch, a feature, or an assembly property panel, or on a version conflict.\n- For an open assembly, the server solves each batch first. Added source .3dbx files must be inside the project folder, and opening or saving files stays with you.\n- Live assembly control supports only coincident, concentric, distance, parallel, and perpendicular mates. Assemblies with exploded views, sub-assemblies, or suppressed, hidden or transparent components are refused with the reason.\n- An assembly can contain component patterns and mirrors; their copies are checked and exported with the rest. The AI cannot add or change a pattern. The limit is 32 components, and 256 components and copies together.',
  'help.aiControl.keywords': 'AI MCP connection agent control undo desktop workspace code',
  'help.aiControl.see': 'undo',
  'help.sheetUnfoldSelected.see': "sheet-unfold sheet-refold flat-pattern",
  'help.sheetUnfoldSelected.keywords': "sheet metal partial unfold machining bends",
  'help.sheetUnfoldSelected.body': "Choose Sheet Metal → Partial unfold, select bend features in the property panel and confirm. A jog selects both bends together. All bends switches to full unfolding. Machine the unfolded material, then Refold. Add any curved bend touched by machining to the selection.",
  'help.sheetUnfoldSelected.summary': "Unfold selected bends for machining while keeping other bends folded.",
  'help.sheetUnfold.summary': "Creates editable flat manufacturing geometry while retaining panel mappings.",
  'help.sheetUnfold.body': "Choose Sheet Metal → Unfold for machining, or Partial unfold and select bends in the property panel. Unselected bends stay folded; a jog is selected as one two-bend group. Sketch and cut holes or slots, then Refold. Features support undo, suppression and saving.\n\nSupports closed-profile bases, flanges, hems, sequential mid bends, jogs and compatible mitred/closed corners. Cuts across selected bend zones must have a constant section normal to sheet thickness. Unselected curved zones, oblique cuts, added material, re-bending across upright flanges and overlapping unfolded material are refused. Mitre developments retain the existing approximate boundary.",
  'help.sheetUnfold.keywords': "sheet metal unfold refold machining",
  'help.sheetUnfold.see': "sheet-unfold sheet-refold flat-pattern mid-bend jog",
  'help.sheetRefold.summary': "Maps machining on unfolded planar panels back to the folded sheet.",
  'help.sheetRefold.body': "Choose Sheet Metal → Refold after the matching unfold feature. Planar cuts use rigid transforms; cuts across unfolded cylindrical bend zones use neutral-length and thickness-radius mapping to native surfaces. Holes, slots and the flat pattern stay associated. Bend-zone cuts must have a constant section normal to sheet thickness. Include every machined curved bend in the unfold selection.",
  'help.sheetRefold.keywords': "sheet metal unfold refold machining",
  'help.sheetRefold.see': "sheet-unfold sheet-refold flat-pattern mid-bend jog",
  'help.toolEllipse.summary': "Draw an ellipse by its center, major-axis endpoint and minor radius.",
  'help.toolEllipse.body': "Pick center, major-axis endpoint, then a smaller minor radius. Select the ellipse to constrain and edit both axis radii using expressions. Its center and major-axis point accept point relations. A line can be tangent, or a point can lie on the curve. Use a circle for equal axes.",
  'help.toolEllipse.keywords': "ellipse major minor axes radius tangent",
  'help.toolEllipse.see': "tool-circle tool-bezier tool-dimension sketch",
  'help.toolBezier.summary': "Draw a cubic Bezier with four control points, endpoint tangency and equal curvature.",
  'help.toolBezier.body': "Pick start, start tangent control point, end tangent control point, then end. The curve passes through the endpoints; the inner points control tangents. Select two open entities to join nearest endpoints and make them tangent: Bezier to line, arc or Bezier. Export retains an exact Bezier. Existing fit splines keep their meaning. When the two curves run on into each other as the tangency is added, they stay that way and do not turn back into a cusp; a tangency added in an earlier version is left as it is, so delete it and add it again to change that. \n\nFor a smoother join select the same two entities and use \"Join nearest endpoints + equal curvature (G2)\": the curves are tangent there and bend equally, so reflections and surfaces show no break. The other curve can be a line, an arc or another control-point curve; at a line the curve becomes straight at the join. It is kept when a radius is changed or a control point is dragged. The \"Curvature Comb\" shows whether both sides bend equally. Adding it moves control points; when the curves would turn back on each other at the join it says so instead of giving a wrong shape.\n\nA spline through points cannot take these two relations as it is; split it first, and the control-point curves that gives can. Existing splines through points are not converted by themselves.",
  'help.toolBezier.keywords': "spline Bezier control points G1 G2 tangent curvature continuity",
  'help.toolBezier.see': "tool-line tool-ellipse sketch-curvature sketch",

  "help.gear.summary": "Build an involute external spur gear from module, tooth count and pressure angle.",
  "help.gear.body": "Choose a construction plane and Spur Gear in Features. Set module, tooth count, pressure angle, face width and bore. Addendum is one module, dedendum 1.25 modules, pitch diameter module times teeth. Backlash is a reduction in this component tooth thickness; reductions on mating components add. Degree-17 Bezier curves approximate the analytic involute; roots are simplified, not hob-generated manufacturing roots. Tooth counts requiring undercut are rejected. No helical/internal gears, profile shift or motion mates. The result is an independent solid; Move/Copy Body can position it.",
  "help.gear.keywords": "gear spur involute module pressure angle teeth",
  "help.gear.see": "rack move-copy-body",
  "help.rack.summary": "Build a straight rack from module, tooth count and pressure angle.",
  "help.rack.body": "Choose a plane and Gear Rack in Features. The rack runs along plane X, tips point along Y, and face width extends along the normal. Length is teeth times π times module. Backing is measured below the roots. Match module and pressure angle with the mating gear; backlash reduces this component pitch-line tooth thickness. Flanks are straight at the pressure angle, with sharp roots; no manufacturing root fillets or motion mates.",
  "help.rack.keywords": "rack pinion module pitch teeth",
  "help.rack.see": "gear move-copy-body",

  "help.toolStretchEntities.summary": "Moves selected endpoints while the rest of each entity stretches with them.",
  "help.toolStretchEntities.body": "Select the endpoints to stretch, then specify base and target points. Unselected endpoints retain their relations.",
  "help.toolStretchEntities.see": "tool-moveEntities tool-extend tool-linearPattern",

  "help.ruledSurface.summary": "Select two rails in order. Straight generators connect them; crossings and degeneracy are rejected.",
  "help.ruledSurface.see": "offset-surface flat-surface",
  "help.radiatedSurface.summary": "Select a line/circular edge and a reference plane. Extends perpendicular to the tangent within that plane.",
  "help.radiatedSurface.see": "offset-surface flat-surface",
  "help.replaceFace.summary": "Select the original face, then a target plane. Parallel planes are supported; neighbouring faces extend or trim.",
  "help.replaceFace.see": "offset-surface flat-surface",

  "help.toolSilhouette.summary": "Projects apparent contours of a selected face into the active sketch.",
  "help.toolSilhouette.body": "Select a model face for its apparent contours along the sketch normal; faces without internal contours use visible boundary edges.",
  "help.toolSilhouette.keywords": "silhouette contour outline curved face",
  "help.toolSilhouette.see": "tool-convert tool-intersect",

  "help.selectUnderdefined.summary": "Selects entities with remaining degrees of freedom from the solver analysis.",
  "help.automaticRelations.summary": "Controls automatic geometric relations independently of snapping.",

  "help.projectedCurve.summary": "Projected Curve",
  "help.projectedCurve.body": "Retains every branch on the selected faces along the projection line. Produces a curve body, which can be a sweep path when its pieces join into one open line (see Sweep).",
  "help.projectedCurve.keywords": "project curve sketch face",
  "help.projectedCurve.see": "helix split-line",

  // ---------------------------------------------------------------- the window
  'helpui.title': 'Help',
  'helpui.button': 'Help',
  'helpui.buttonTip': 'Help (F1): opens the help on what you are doing',
  'helpui.whatIsThis': 'What Is This?',
  'helpui.whatIsThisTip': 'Then click any button or panel to open its help (Esc to cancel)',
  'helpui.search': 'Search help…',
  'helpui.contents': 'Contents',
  'helpui.noResult': 'Nothing found.',
  'helpui.related': 'Related topics',
  'helpui.close': 'Close',
  'helpui.back': 'Back',
  'helpui.pressF1': 'Press F1 for more',
  'helpui.noBody': 'This topic has no detailed text yet; its short description is above.',
  'helpui.shortcut': 'Shortcut: {key}',
  'help.group.concept': 'Basics',

  // ---------------------------------------------------------------- concepts
  'help.conceptOverview.title': 'Getting Started',
  'help.conceptOverview.summary': '3D-Craft is a parametric 3D CAD: draw a sketch, then turn it into a solid with features.',
  'help.conceptOverview.body':
    'A typical way to work:\n\n- Click a plane (Front, Top, Right) in the tree and press Sketch on the Sketch tab to enter a sketch.\n- Draw entities, add dimensions and relations, then press Exit Sketch.\n- Select that sketch, press a command such as Extruded Boss/Base on the Features tab, set it in the left panel and press ✔.\n- Later, double-click a feature in the tree to change its values; the model rebuilds.\n\nHover over any button for a one-line description; press F1 to open this help, or press What Is This? and click any button or panel to read about it.',
  'help.conceptOverview.keywords': 'start begin tutorial workflow basics',
  'help.conceptOverview.see': 'sketch extrude concept.sketch-snaps concept.selection',

  'help.conceptSelection.title': 'Selecting',
  'help.conceptSelection.summary': 'Click faces, edges and features in the graphics area or the tree; hold Ctrl to add to the selection.',
  'help.conceptSelection.body':
    '- Click to select; in the tree a click only selects, a double-click edits.\n- Hold Ctrl and click to add to the selection or take from it.\n- With nothing being edited, edges and vertices can be clicked too (the "Selection Filter" at the top left, shown with F5, chooses one kind, as in SolidWorks; F6 makes every kind pickable again); select the edges first and then press Fillet, Chamfer, Edge Flange, Hem or a surface command that takes edges: the selected edges are taken in. Click on empty space to let go.\n- In a sketch, drag on empty space to box-select.\n- When a panel waits for a face or an edge, click it in the graphics area; what you pick is listed in the panel.',
  'help.conceptSelection.keywords': 'pick multiple box select Ctrl',

  'help.conceptFeatureTree.title': 'The Tree (FeatureManager)',
  'help.conceptFeatureTree.summary': 'Lists the features of the part, in the order they were made.',
  'help.conceptFeatureTree.body':
    '- Click to select, double-click to edit a feature or a sketch.\n- Right-click to suppress, delete, show or hide.\n- A reference plane with a sketch on it is hidden by default; the eye at the right of its row shows it, and the choice is saved with the part.\n- A feature that fails changes its icon; the message in the status bar says why.\n- The order is the order of rebuilding: a feature uses the result of those above it.\n- Feature names must be unique. If a name is taken, the message suggests an available one.\n- Curves have their own folder. Expand Parameters to see variable values or double-click it to open Equations.\n- Right-click a feature and choose Mark as estimate. For a variable, select Estimate in Equations. The Estimates button above the tree filters by these marks.',
  'help.conceptFeatureTree.keywords': 'FeatureManager feature tree suppress delete parameters curves estimates',

  'help.conceptPropertyManager.title': 'The Panel (PropertyManager)',
  'help.conceptPropertyManager.summary': 'While you make or edit a feature its parameters are docked on the right of the graphics area (or in a floating window); press Apply to accept, Cancel to give up. A sketch keeps its panel on the left and ends with ✔.',
  'help.conceptPropertyManager.body':
    '- The selection lists in the panel wait for you to click in the graphics area; each picked edge or face is a small chip, and its name is the chip\'s tooltip.\n- Press Enter to accept a value; a value may be an expression or the name of an equation variable.\n- Apply makes the feature, Cancel gives up; Apply is off while an entry is wrong.\n- ⧉ in the title turns the panel into a window you can drag (the graphics area gets its full width back), ⇥ docks it on the right again; the choice is remembered.\n- What a field means is in its tooltip (a label with a dotted underline has one); ? in the title or F1 opens the full help.\n- The dot and text at the bottom tell the preview: green is live, orange is updating, red means an entry needs correcting.\n- Docked on the right, the panel narrows the graphics area and the model stays where it is; when part of the model would be under the panel, it moves left by just that much. Closing the panel moves it back (not if you moved or turned the view while the panel was open).\n- While the panel is open the graphics area shows the model before this feature; press Apply to see the result (as with Shell).',
  'help.conceptPropertyManager.keywords': 'panel PropertyManager accept',

  'help.conceptSketchSnaps.title': 'Sketch Snaps and Inference',
  'help.conceptSketchSnaps.summary': 'While sketching, the cursor snaps to points, lines and edges of the model, and adds horizontal, vertical, collinear, parallel and perpendicular relations by itself.',
  'help.conceptSketchSnaps.body':
    'When the cursor is near something, it lights up, its name appears next to the cursor, and clicking makes the matching relation:\n\n- Coincident: on an existing sketch point or the origin; the two become one point.\n- Midpoint, On entity: the middle of a line or of an arc (the middle of its sweep; when the arc changes the point stays in the middle), or anywhere on a line, circle or arc.\n- Horizontal to point, Vertical to point: when the cursor is level or plumb (within 5 pixels) with another sketch point (an end, a center, the origin), a gray dotted line joins them and a horizontal or vertical relation is added; lined up with two points, it snaps to where the lines cross.\n- Horizontal, Vertical: a line you draw is within 3° of horizontal or vertical from its start.\n- Collinear, Parallel, Perpendicular: a line you draw is within 3° of the direction of another line: starting on that line it is collinear (a gray dotted extension is drawn), otherwise parallel; a quarter turn away it is perpendicular; that line lights up.\n- Tangent: a line drawn from the end of an arc along its tangent; or, with the cursor near the point where a line from its start would touch a circle or arc, it snaps there and the tangent relation is added.\n- Perpendicular (foot): with the cursor near the foot of the perpendicular from the start of the line onto another line, it snaps there; the new line is perpendicular to that line and ends on it.\n- Intersection: with the cursor near where two entities cross, the new point becomes the intersection of both.\n- Quadrant point: the 0°, 90°, 180° and 270° places of a circle or arc; the new point is on the entity and level or plumb with its center.\n- On extension: past the end of a line, near where it would go on, the cursor snaps onto its extension (a gray dotted line from that end) and the new point is put on that line. Only when no other snap or inference applies.\n- Grid and angle (off by default): with the grid turned on in System Options light gray grid lines are drawn (every fifth a little darker) and a free point goes to where they cross; zoomed out so far that they would be closer than 8 pixels, the lines and the snap both step up to 2, 5, 10 … times the spacing, so a snapped point is always on a drawn line; with the angle turned on the direction of a line goes to a multiple of the angle step (within 3°); holding Shift while drawing a line makes its length a multiple of the grid spacing.\n- Model end point, Model midpoint, Model center, On model edge: when you sketch on a face, the edges of that face are snapped to; clicking makes that edge an entity that follows the model (purple) and the new point coincident with it, so the sketch moves when the model changes.\n- Edges of the model off the sketch plane are snapped to as well, projected onto it along its normal (straight edges, and circles and arcs parallel to the plane; not a line square to the plane nor a tilted circle); the edge is shown dashed. Clicking makes it a construction entity that follows the model (dashed, never part of a profile). Where several edges project onto the same place, the one nearest the plane is taken.\n- Pierce point: where a straight edge passes through the sketch plane. Clicking makes a point that follows the edge (as Pierce does). Curves (an arc, a spline, a helix) count too, at each place they cross the plane.\n- Model vertex: a vertex no edge leads the cursor to (an apex, or one whose edges are square to the plane or are tilted circles), projected onto the sketch along its normal. Clicking makes a point that follows that vertex, with no construction edge.\n\nOrder of preference: the sketch\'s own points and midpoints first, then the model\'s ends, centers and midpoints (edges in the plane before projected edges and pierce points), intersections, quadrant points, tangent places and feet of perpendiculars, then places on sketch entities, then places on model edges, and only then horizontal, vertical, collinear and the like.\n\n"Sketch snaps" in System Options turns the whole thing off (nothing snaps and no relation is added by itself), or just some of the snaps. Hold Ctrl while sketching and the click lands where the cursor is, with no snap and no relation added; letting go of Ctrl brings them back (as in SolidWorks). While a drawing tool is active, right-click > Quick snaps keeps only one snap on and the others off until the tool changes or you end it.\n\nRelations added this way may make a relation you add by hand redundant; delete the automatic one from the relation list in the sketch panel.',
  'help.conceptSketchSnaps.keywords': 'snap inference dotted line horizontal to point vertical to point collinear parallel model edge magnet',
  'help.conceptSketchSnaps.see': 'sketch tool-line tool-convert',
  'help.conceptView.title': 'Viewing the Model: Mouse and Keyboard',
  'help.conceptView.summary': 'Turn, pan and zoom the view with the middle mouse button or the keyboard, as in SolidWorks; Ctrl+Shift+Z goes back a view.',
  'help.conceptView.body':
    'Mouse:\n\n- Drag with the middle button (the wheel) held: turn; Ctrl + middle drag: pan; Shift + middle drag: zoom; turn the wheel: zoom about the cursor.\n- On a touchpad, Alt + left drag turns.\n\nThe view cube (top right, as FreeCAD\'s navigation cube):\n\n- Its edges and corners are cut off, which leaves 26 faces: the 6 octagonal sides look from that side, the 12 edge faces at 45° from halfway between two sides, the 8 hexagonal corner faces along the cube\'s diagonal (isometric). The face under the cursor lights up.\n- The arrows around it (up, down, left, right) turn the model about its middle, and the two curved ones roll it in the plane of the screen (the right one clockwise), by the angle set in System Options (45° at first, apart from the arrow keys).\n- The ⌂ at the lower left returns to the isometric view; the ⇄ at the lower right turns to the back: the model is turned 180° to show exactly the opposite side, the top of the screen unchanged.\n\nKeyboard (as inSolidWorks; not while typing in a field, nor on a drawing):\n\n- Left, Right: turn about the screen\'s vertical axis through the model\'s middle, by the angle set in System Options (15° at first); Up, Down: about the horizontal axis. With Right, the side that faced you goes to the right.\n- Shift + arrow: a quarter turn (90°).\n- Alt + Left/Right: roll in the plane of the screen (Alt+Right is clockwise), by the same angle.\n- Ctrl + arrow: pan by a tenth of the view.\n- Shift+Z: zoom in; Z: zoom out (1.25 times each).\n- Ctrl+Shift+Z: back to the previous view (ten are kept; turning, panning and zooming with the mouse and the standard views count too).\n- Space bar: View Orientation; click a standard view to go to it.\n- Ctrl+1 to 7: front, back, left, right, top, bottom, isometric; Ctrl+8: normal to (in a sketch); F: zoom to fit.\n\nChoose Transparent Shaded from Display Style at the upper left of the graphics area. Adjust opacity (10–90%); lower values reveal more internal structure while keeping shaded colors and edges. Applies to parts and assemblies; return to Shaded With Edges for the usual view. This is a view setting and does not change geometry or drawings. Translucent section views omit opaque caps and keep cut boundaries.\n\nAn assembly also has Color by part in the view bar: components of one part file share a color and different parts get different ones (a mirrored part counts as another), over any appearance color of the part file. Display only: no file is written and exports are not affected; this browser remembers the switch. Selection, hover and drag collision keep their own colors.',
  'help.conceptView.keywords': 'rotate pan zoom arrow keys keyboard mouse middle button wheel view previous view space bar roll transparent shaded opacity',
  'help.conceptView.see': 'fit view-front view-iso options',

  'help.conceptDrawingDimensions.title': 'Dimensions on a drawing',
  'help.conceptDrawingDimensions.summary': 'Linear, diameter, radius and angle dimensions on the views of a drawing; the numbers always come from the model.',
  'help.conceptDrawingDimensions.body':
    'Select a view in the drawing panel; the Dimensions section makes all of them at once (overall size, holes, where the holes are), or you choose:\n\n- On the sheet (Smart Dimension): point at a line and click on empty paper for its length, at a circle for its diameter, at an arc for its radius, or at two elements for a distance or an angle. The ▾ beside Smart Dimension has the Horizontal, Vertical, Aligned, Angular, Radius and Diameter kinds; right-click a line, vertex or circle for the kinds that start from it. Right-click a view or the sheet for the Dimensions and Annotations submenus, the same commands as the Annotation tab, and for a view also Section, Detail, Properties and Delete.\n- The dimension line can be drawn on the view itself (as in ISO 129-1): the arrow tips touch the outline that is measured, and where that outline crosses the line no extension lines are drawn, because they would lie on top of it; where it stops short of the line (at a rounded corner, say) or a point is measured, an extension line still runs from its end or from the point; the same pair of features is measured, so the number does not change. Drag the dimension line into the view to switch, and out of it to go back outside: the offset then follows the pointer, and the dimension returns to where it was. The property panel has a "Draw the dimension line on the view" switch and a "Place (view millimetres)" field to set it exactly; the place is in the millimetres of the view itself (the y of the view for a horizontal dimension, its x for a vertical one), so it stays with the part when the view is scaled. An aligned dimension has no such place, so none is offered.\n- Alt-drag a single dimension label to move it in both paper axes. The dimension line stays in place. The property panel also offers Text X offset and Text Y offset in paper millimetres. Set both to zero to reset.\n- Drag a horizontal or vertical dimension line close to a parallel dimension line to snap them into alignment. Hold Alt while dragging the line to bypass the snap. A new straight-edge chamfer callout follows the referenced model edge when the chamfer changes.\n- Smart Dimension, linear and ordinate tools can use the crossing of two visible straight model edges from the same part. Hold Shift when pointing to select a virtual intersection on the extensions. The drawing stores both edge references and recomputes the point after model changes.\n- Linear: the horizontal, vertical or aligned distance between two planes or circles (seen edge-on or as circles).\n- Diameter and radius: pick a circle or a hole; it can be written \"4×Ø9\". A diameter seen from the side, an angle and a chamfer take a count too (\"2×\"); the completeness check counts them all as sized only when the view has exactly that many equal ones (diameters by radius; chamfers, and angles over 5°, by tilt and size, the pieces of one cut plane as one), and a \"2×\" typed into a prefix or a text does not count. A slanted face is sized by its angle and placed by its corners: where it ends on a face seen as a horizontal or vertical line, that corner needs a distance (the angle and one corner place the other), and a 45° slant between a horizontal and a vertical face is written as a chamfer, "C1", which places both; with "Hole callout" ticked a hole carries what the model knows of it: through or depth, counterbore (C\'BORE Ø15 DEEP 8), countersink (CSK Ø12 90°, read from the cone at the mouth); a tapped hole is written by its thread with the drilled hole the model really has, like M6 THRU (TAP DRILL Ø5), and the thread is as deep as the drilling because the model has no thread. With a cosmetic thread annotation, its evaluated length and specification are used instead; the drill depth is listed separately. The callout style selector switches between localized text and manufacturing symbols. DXF writes DEPTH/CBORE/CSINK for font compatibility; PDF does so when the font lacks these symbols. No thread tolerance class is invented.\n- Automatic dimensions are not repeated: a distance, or the size of a hole, an arc or a fillet, that another view of the same part has already (on any sheet) is left out, and how many were is said; the dimensions on the drawing are not changed. A reference dimension in parentheses and one whose text you replaced do not count. A hole is dimensioned again when its other dimension does not write the callout (its depth, for one). What is not certain to be the same is added. To repeat one in this view, use Smart Dimension.\n- Repeated dimensions: "Repeated dimensions" on the Annotation tab lists in the left panel, group by group, the dimensions of the whole drawing (every sheet, and within one view too) that say the same, with the view and sheet each is on. Click one to go to its sheet and see it lit. Tick the ones to delete, then press Delete; nothing is ticked beforehand, and the deletion can be undone. The one suggested to keep is marked: first one with a tolerance, a hole callout or added words, then one that gives more places at once, then the one added earlier. When tolerances or added words differ, you are told to check first. Each dimension stays in at least one place: with all of a group ticked, nothing can be deleted. Angles, chamfers, pitch circle diameters, reference dimensions and ones whose text you replaced are not compared, and values that follow from adding or subtracting others are not worked out.\n- Feature words that follow the model: a modelled thread, a tapped hole into a curved face, a chamfer or fillet where a hole meets one, and a long taper do not show their size by their shape. With "Hole and feature callouts" ticked, the automatic dimensions write it after the diameter of that feature in the view; where there is none, as a note pointing at the feature; what this view cannot point at is said, so dimension a view that shows it. The drawing keeps which feature the words are of, not the words, so they change when the part does. Once the feature is deleted or suppressed they are not drawn, and the panel says so and can remove the link. A note you type over no longer follows the model. Notes are not moved for you: drag them after a large change of the part. Words already typed into an older drawing stay as they are.\n- Angle: pick two planes seen as lines (square to the view\'s x or y, or slanted); the arc is drawn where the two lines meet, its radius can be changed (Arc radius), and \"Use the other angle\" takes the supplement. The angle is the one between the two rays that run from where the lines meet toward the middle of each face, for example the top of a block and a 45° chamfer enclose 135° (45° with the supplement). Two parallel faces have no angle, and it says so.\n\n- Each dimension can have a tolerance (limits; for linear and diameter also an ISO 286 fit) and be made a reference dimension (in parentheses).\n- The number is worked out from the model every time, so it follows when the model changes; an element that is gone is reported with the reason.\n- Drafting standard: the sheet settings offer CNS 3 (the default for a new drawing, which Options can change) or ISO, for every page of the drawing. CNS draws three line widths chosen by sheet size (0.7 / 0.5 / 0.25 mm on A0 and A1, 0.5 / 0.35 / 0.18 mm on A2 to A4), hidden lines medium, and centre lines as a dash of about 20 mm, a gap of about 1 mm and a dot; its frame is 25 mm from the left edge (for binding) and 15 mm (A0 to A2) or 10 mm (A3, A4) from the others. ISO draws outlines 0.5 mm and the other lines 0.25 mm, with the frame 20 mm from the left. A drawing saved before this setting existed opens as ISO and looks as it did. The PDF, SVG, DXF and the preview all follow the setting. The CNS values come from CNS teaching material and are still to be checked against the CNS 3 text.\n- View captions and automatic layout: a view drawn at a scale other than the sheet\'s includes its scale in the default caption. To show the scale of an isometric view, use <SCALE> in its caption. Custom caption text is kept as written. MCP auto-drawing keeps adjacent views (including their dimensions and captions) at least twice the dimension text height apart, picks a side-on view of the revolution axis as the main view for turned parts (coaxial surfaces of revolution ≥ 50% of surface area), puts every page on the same sheet size with unique section and detail letters across the drawing (marking a base view redrawn on page 2 as a reference to page 1), and places non-empty detail views (ink ratio ≥ 0.25, at standard ISO 5455 scales) beside their parent view with an unobstructed line of sight.\n- Select a hole callout or note and set Maximum text width (mm) in Properties. The preview and exports wrap at that width, and continuation lines in numbered items align with the text.\n- Changing the revision in Sheet Format adds a history entry with the local date and drawn-by value. You can also add, edit, or delete entries there. All sheets show the current revision, the first sheet draws the latest three, and the drawing file stores the full history.\n\n- Bolt circles: when a view shows equal holes equally spaced round one circle, "Make one from a list of elements" in the dimension panel lists the bolt circles, and "PCD pitch circle" adds the pitch circle diameter, written "PCD Ø25" ("PCD " is a prefix you can change). With one hole on a centre line through the middle, the PCD and a counted diameter ("12×Ø2") fix every hole, so the self-check needs no coordinates for them; the PCD is not the hole\'s size.\n- Swept paths (through drawing commands or AI control; the panel does not offer sketch arcs yet): a radius can point at an arc of the sketch a sweep follows (the R of a bent pipe); its leader must land on the arc, and the arc is drawn as a centre line. The self-check asks for a radius on every arc of a swept path and for the places where the path changes from straight to bent; the tube\'s diameter is given once for the whole sweep.\n- Hatching of single parts in a section of an assembly: click the hatching of a part on the sheet (anywhere on its cut face, not only on a line); the part is lit and the property panel shows "Hatching of one part", where you change its spacing or angle; the part can be picked from the list there too. Press and drag still moves the view, and a click where nothing is hatched, such as in a hole, chooses the view alone. Where two parts overlap, the one with the nearest hatch line is chosen. Only this section view and the details taken from it change; "This part: automatic" puts it back.',
  'help.conceptDrawingDimensions.keywords': 'PCD bolt circle pitch circle sweep path bend radius dimension angle diameter radius tolerance drawing dimension line on view extension line',

  // ---------------------------------------------------------------- file
  'help.newPart.summary': 'Starts an empty part with the Front, Top and Right planes.',

  'help.newPart.body':
    'Starts an empty part.\n\n- When the present part has unsaved changes it asks first whether to save.\n- The feature tree of the new part holds only the "Origin" and the front, top and right planes, and the 3D window is empty.\n- The material and other settings of the new part come from the "template for New part" in System options (blank at first); to choose a template use "New part (template)…".\n- Next: select a plane, press "Sketch" to draw an outline, and grow a shape with "Extruded Boss/Base".',

  'help.newPart.keywords': 'new part empty planes template',

  'help.newPart.see': 'new-part-template sketch extrude',
  'help.newPartTemplate.summary': 'Starts a new part from a template, which sets the material and document settings (blank, carbon steel, aluminium, plastic, CNS drafting).',

  'help.newPartTemplate.body':
    'Starts a new part from a template: choose one and the material and document settings of the new part are set already.\n\n- Blank: no material.\n- Carbon steel, Aluminium (material aluminium alloy 6061), Plastic (material ABS), CNS drawing (carbon steel, drawing standard CNS, 2 decimals).\n- To have "New part" always use a template, choose it in System options under "Template used by New part".\n- There are no custom templates.',

  'help.newPartTemplate.keywords': 'template new part material aluminium plastic CNS',

  'help.newPartTemplate.see': 'new-part options properties',
  'help.newAssembly.summary': 'Starts an empty assembly; then insert components and add mates.',

  'help.newAssembly.body':
    'Starts an empty assembly (.3dba): several parts put together.\n\n- The first time you "Choose the project folder": an assembly finds its parts by relative paths, so the program has to be told which folder the parts are in; allow the browser to access it when it asks.\n- The "Start the assembly" panel appears, and the list "Parts to insert" holds the parts (.3dbx) and assemblies (.3dba, marked "3DBA") of the project folder. Click one, wait for it to load (the panel shows progress), and press ✔ to put it at the origin.\n- The first component is fixed at the origin automatically; add the others with "Insert component" and position them with mates.',

  'help.newAssembly.keywords': 'new assembly project folder components',

  'help.newAssembly.see': 'insert-component mate fix-component',
  'help.newDemo.summary': 'Opens a demo part to look at what features can make.',

  'help.newDemo.body':
    'Opens a demonstration part: a block of 20 × 10 × 5 mm with one rounded edge.\n\n- The feature tree has "Sketch1", "Extrude1" and "Fillet1", and the volume at the bottom is 991.416 mm³.\n- Use it to see what features look like, or for the steps of the verification manual, without drawing anything.\n- It is a new unsaved part and can be changed freely.',

  'help.newDemo.keywords': 'demo part example block fillet',

  'help.newDemo.see': 'new-part sketch fillet',
  'help.open.summary': 'Opens a part (.3dbx) or an assembly (.3dba) file.',

  'help.open.body':
    'Opens a part (.3dbx) or assembly (.3dba) file.\n\n- The browser\'s own "Open file" window appears; find the file and press "Open". Press "Allow" when the browser asks for access; when the present file has unsaved changes it asks first whether to save.\n- The desktop version opens an assembly or a drawing with the folder the file is in, and asks you only when a referenced file lies above or beside that folder. On a network drive the desktop program reads that folder for the page, and the first time a file is to be written in it a window asks once whether to allow it. In a browser, the first time you choose the "project folder" (the folder the .3dba is in), because a browser does not let a program read the files beside one on its own. Firefox and Safari cannot choose folders of the computer: use File → Browser Projects… there.\n- While parts load, the bottom of the window shows progress.\n- After a crash, or when the tab was closed by accident, the program asks whether to recover the unsaved part.',

  'help.open.keywords': 'open file part assembly project folder',

  'help.open.see': 'save save-as new-assembly',
  'help.save.summary': 'Saves the file; asks where when it has no name yet.',

  'help.save.body':
    'Saves the present file; when it has no name yet it asks where to save.\n\n- A "*" after the tab title and the file name means there are unsaved changes.\n- After saving, the bottom of the window says "Saved …".\n- There is also autosave: some seconds after the last change (changeable in System options, 5 seconds at first) a temporary copy is kept; after a crash, or after closing the tab, "Found an unsaved part" appears and you can "Recover" or "Discard"; a recovered part has not been saved yet and needs "Save as".',

  'help.save.keywords': 'save autosave recover unsaved',

  'help.save.see': 'save-as open options',
  'help.saveAs.summary': 'Saves under a new name or place; saving an assembly elsewhere rewrites the relative paths of its parts.',

  'help.saveAs.body':
    'Saves under a new file name or in a new place.\n\n- When an assembly is saved in another folder, the relative paths of the parts are rewritten, and the undo history with them.\n- A drawing has to be saved inside the project folder; outside it, it says "A drawing must be saved inside the project folder …".\n- A part that has not been saved yet (a new part, a recovered part) uses this for its first save too.',

  'help.saveAs.keywords': 'save as rename folder relative paths',

  'help.saveAs.see': 'save open new-drawing',
  'help.packAndGo.summary': 'Packs an assembly, a drawing or a part with every file it uses into one .3dbp file, to take to another computer or send to someone.',

  'help.packAndGo.body':
    'An assembly keeps only the paths of its parts, not their shapes, so the assembly file alone does not open elsewhere. A package holds every file it uses in one.\n\n- Save first, then "File → Pack and Go…": the program follows what the file uses — an assembly\'s parts and sub-assemblies, the parts or assemblies of a drawing\'s views, the masters of a part\'s derived bodies — to the end, each file once; files of the folder nothing uses are left out. The browser downloads a .3dbp.\n- When a file it uses is missing (not in the project folder, or outside it) nothing is packed and the missing files are named: a package without them would not open elsewhere either.\n- To open one, choose the .3dbp in "Open", then the project folder to unpack it into (a folder of the computer or a browser project); the files go in at their own subfolders, then the main file opens.\n  - Files the folder does not have: added.\n  - Files it has with the same contents: skipped.\n  - Files it has with other contents: listed, each ticked to be replaced by the package\'s; untick one to keep the folder\'s. Nothing is written until "Unpack and Open"; "Cancel" changes nothing.\n- A package is a ZIP: renamed to .zip it unzips with any tool; 3dbp.json in it names the main file and the files. A package whose paths would leave the folder, or whose files are not those it lists, is refused whole.',

  'help.packAndGo.keywords': 'pack and go package 3dbp take send assembly part unpack update replace',

  'help.packAndGo.see': 'open save-as browser-projects',
  'help.browserProjects.summary': 'Keeps a project in the browser, so Firefox and Safari can make assemblies and drawings too; export it as a .zip to keep a copy, import it again.',

  'help.browserProjects.body':
    'Keeps a project in the browser\'s own storage. Firefox and Safari do not let a page read and write folders of the computer, so assemblies and drawings cannot find their parts there; a browser project works in them, and in Chrome and Edge too.\n\n- "File → Browser Projects…": type a name and press "Create", or press "Import Project (.zip)…" to make a .zip of the computer a project (a single folder at the top of the .zip is taken off). After "Use", new parts, assemblies and drawings are saved and opened in that project.\n- Where the project folder is asked for (inserting the first component, say), the dialog lists the browser projects too: press "Use". Firefox and Safari show only these.\n- In a browser project, "Open", "Save As" and "Insert Component → Browse" use the program\'s own dialog: the files of the project; a name may include folders ("parts/pin.3dbx"); an existing name asks before replacing. "Add from the Computer…" copies a part or STEP file of the computer into the project; "Open from the Computer…" opens it without copying.\n- **Risk and backup**: clearing this site\'s data deletes the projects with it, and another computer or browser does not see them. So:\n  - The first time, the program asks the browser to keep the data for good (Firefox asks you: allow it); the bottom of the dialog says whether the browser agreed and how much space is used.\n  - "Export" downloads the whole project as a .zip; unzipped it is the same folders, which Chrome or Edge can also open as an ordinary project folder. Each project remembers when it was last exported.\n  - Saving into a project not exported for more than 7 days (or never) reminds you once to export it.\n- "Delete" needs a second press on "Delete for Good"; the project of the open assembly, drawing or part cannot be deleted.',

  'help.browserProjects.keywords': 'browser projects browser project Firefox Safari export import zip backup storage OPFS',

  'help.browserProjects.see': 'open save-as new-assembly',
  'help.exportStep.summary': 'Writes the part or assembly as a STEP file, which other CAD programs can open.',

  'help.exportStep.body':
    'Exports the part or assembly as a STEP file that other CAD programs can open.\n\n- Part: a window appears; choose the "format" (AP242, for example), tick "With colors", choose the "coordinate system" ("Part origin" at first, or one you made, whose origin and axes then become those of the file) and press "Export".\n- The browser downloads a .step file, and the bottom of the window says "Exported …".\n- Assembly: the hierarchy is the components, in their assembled positions (not the exploded ones), a sub-assembly is one level, and face colors go out too.\n- Surface bodies go out as shells; offset surfaces are converted to B-splines, and whether other CAD programs can read that has not been tried.\n- Open it in eDrawings or another CAD to see whether the shape and the colors are right.',

  'help.exportStep.keywords': 'export step file coordinate system colors AP242',

  'help.exportStep.see': 'import-step coord-sys export-stl export-iges',
  'help.exportIges.summary': 'Writes the part as an IGES file, for older CAD programs and mold shops that read only IGES.',

  'help.exportIges.body':
    'Exports the part as an IGES 5.3 file. For an assembly use "Export STEP": IGES export of assemblies is not done.\n\n- A window appears:\n  - "Written as": "Trimmed surfaces" (the default) is read by nearly every CAD program, which sews them into a solid itself; "Solid (B-rep)" reads back as a solid, but some programs do not read it.\n  - "Unit": mm or inch.\n  - "With colors" and "Coordinate system" are as for STEP.\n  - Press "Export".\n- The browser downloads an .igs file.\n- IGES text is ASCII only: each character of a name that is not ASCII is written as _, and the message at the bottom says so.\n- Closed tori and spheres are written in two halves, as for STEP; offset surfaces are converted to B-splines.',

  'help.exportIges.keywords': 'export iges igs file trimmed surfaces solid brep unit inch colors',

  'help.exportIges.see': 'export-step import-step coord-sys',
  'help.exportStl.summary': 'Writes a part or an assembly as an STL (triangle mesh) file: binary or ASCII, mm or inch, optionally one file per body or component.',

  'help.exportStl.body':
    'Exports the solids of the part, or the assembly, as an STL (triangle mesh) file, for 3D printing and slicing programs.\n\n- A dialog comes first: the format (binary is smaller; ASCII is text), the unit (STL does not record one, so whoever reads it must choose the same), the mesh quality (the document\'s "Display and export quality" unless you choose; on coarse a cylinder shows the edges of a polygon) and, for a part, the coordinate system.\n- A part with two or more bodies can be written "one file per body"; an assembly "one file per component". You then download a ZIP holding one file per body or component, named after it.\n- In an assembly each part is placed where its component is, also inside sub-assemblies; suppressed components are not written.\n- Reference bodies and imported meshes are not written.\n\nVerified example: a 40 × 30 × 20 block is 12 triangles in STL and reads back as 24000 mm³; written in inches its numbers are those in mm divided by 25.4.',

  'help.exportStl.keywords': 'export stl mesh printing fineness quality binary ascii unit inch assembly zip body',

  'help.exportStl.see': 'export-step properties export-image',
  'help.exportObj.summary': 'Writes a part or an assembly as an OBJ file (a triangle mesh with colors), for rendering, animation and viewer programs.',

  'help.exportObj.body':
    'Exports the part or the assembly as an OBJ file.\n\n- A dialog comes first: the unit (OBJ does not record one, so whoever reads it must choose the same), the mesh quality and, for a part, the coordinate system.\n- Each body of a part is an object in the file; in an assembly each component is an object, where it is; suppressed components are not written.\n- Where colors were chosen with "Appearance", you download a ZIP holding the .obj and the .mtl (the colors); keep the two in one folder. With no color chosen you download the .obj alone.\n- Faces without a color are grey in a file that has colors.\n- Reference bodies and imported meshes are not written.\n- OBJ is export only; it cannot be imported.',

  'help.exportObj.keywords': 'export obj mtl mesh color rendering unit inch assembly',

  'help.exportObj.see': 'export-glb export-stl export-step',
  'help.exportGlb.summary': 'Writes a part or an assembly as a GLB (glTF 2.0) file: one file with the mesh and the colors, for web 3D viewers and AR.',

  'help.exportGlb.body':
    'Exports the part or the assembly as a GLB file (the single-file form of glTF 2.0).\n\n- A dialog comes first: the mesh quality and, for a part, the coordinate system.\n- As glTF requires, the file is in metres with y up, so 40 mm is 0.04 in it.\n- The face colors chosen with "Appearance" are in the same file; faces without one are grey.\n- Each body of a part is an object; in an assembly each component is an object, and components of the same part share one mesh; suppressed components are not written.\n- Reference bodies and imported meshes are not written.\n- GLB is export only; it cannot be imported.',

  'help.exportGlb.keywords': 'export glb gltf mesh color web ar assembly',

  'help.exportGlb.see': 'export-obj export-stl export-step',
  'help.exportImage.summary': 'Saves what the graphics area shows as a PNG image.',

  'help.exportImage.body':
    'Saves what the graphics area shows now as a PNG picture.\n\n- The view, the display type and the section are as they are now.\n- The browser downloads a .png file; open it in a picture viewer.',

  'help.exportImage.keywords': 'export image png picture screenshot',

  'help.exportImage.see': 'export-stl view-iso',
  'help.exportDisassembly.summary': 'Exports the current exploded view and assembly BOM as interactive offline HTML.',
  'help.exportDisassembly.body': 'Add at least one step to an assembly exploded view, then choose File > Export Interactive Disassembly. Open the downloaded HTML in a WebGL 2 browser to step through the disassembly and select visible instances from the view or BOM. BOM quantities include hidden parts.',
  'help.exportDisassembly.keywords': 'export disassembly exploded view HTML offline BOM',
  'help.exportDisassembly.see': 'explode bom',
  'help.newDrawing.summary': 'Makes a drawing of a saved part or assembly (not while the file has unsaved changes).',

  'help.newDrawing.body':
    'Makes a drawing of a saved part or assembly (the command is grayed while the part has unsaved changes).\n\n- The first time you choose the "project folder" (the folder with the part files); the drawing has to be saved inside that folder too (.3dbd).\n- The window becomes the drawing: an A3 landscape sheet with the front, top and right views (first angle projection), and a title block at the bottom right (the drawing name is taken from the part).\n- The sheet section: size (A4, A3 …), orientation, scale (with "Best fit"), projection (first or third angle); the views always stay on the sheet.\n- Views: "Show hidden lines" can be ticked; drag a view to move it (it is remembered) and "Auto layout" returns to the automatic places.\n- The title block is filled in field by field: company, name, number, material, drawn by, date, revision, general tolerance, scale, projection.\n- Unspecified tolerances: \"Unspecified tolerances\" in the sheet properties sets a table, drawn beside the title block. One of two rules: \"By decimals written\" (a row each for X, .X, .XX, .XXX and .XXXX, and an angle tolerance), or \"ISO 2768-1 by size\" with a class f, m, c or v. A general roughness Ra can be added. A dimension without its own tolerance takes the table\'s value; selecting it shows its tolerance and where it comes from in the property panel. A number no row covers (for example 100, a whole number, with no X row) says why, and the drawing check C8 reports it. The decimals counted are the ones written: with trailing zeros off, 10.50 is written 10.5 and takes the .X row. ISO 2768 sets an angle by its shorter leg; an angle between two faces has no leg to measure and is reported, not guessed. \"Unspecified tolerances of new drawings\" in Options is what new and automatic drawings start with; each drawing can change its own.\n- Projected views, section views and detail views can be added, and dimensions put on (see "Dimensions on a drawing").\n- A sheet metal part can have a "Flat pattern" view (choose "Flat pattern" in the direction list of the views or of the new view): it draws the outline and holes of the flat pattern, with the bend lines as chain lines; for a part that is not sheet metal the view says why. No projected or section view can be made from a flat pattern (the folded part is not seen in it), a detail can; dimensions can be attached to its native flat geometry, with bend notes and a bend table available in view properties.\n- The drawing reads the part files from the project folder: change the part, save, reopen the drawing and it follows; when an element a dimension refers to is gone, the dimension says "the element the dimension refers to was not found".',

  'help.newDrawing.keywords': 'drawing sheet views title block three views first angle third angle unspecified tolerances general tolerances ISO 2768 decimals surface finish',

  'help.newDrawing.see': 'concept.drawing-dimensions save-as export-step',
  'help.autoDrawing.summary': 'Makes a whole drawing of a saved part in one command: views, section, dimensions and sheet size.',
  'help.autoDrawing.body':
    'Choose "Drawing from Part" in the File menu. Save the part first (the command is grayed while there are unsaved changes). Parts only, not assemblies.\n\n- First choose the direction of the main view. The directions are listed best first, as the program ranks them, with how many round elements each shows in their true shape and how much of it is hidden; the suggestion is chosen, so Make Drawing as it is keeps it. Also choose how the part lies: Automatic lays a part clearly taller than wide flat, unless upright leaves a cleaner sheet; Flat always turns it a quarter; Upright never.\n- Dimensions taken from the part’s own values (an extrusion’s depth, a sketch dimension) record where they came from: select one and the panel says which. If you point the dimension at other elements, it no longer says so.\n- The program chooses the projected views, adds a section where the inside is hidden, an isometric view, dimensions, the sheet size and the scale, in the current drafting standard.\n- The drawing opens unsaved. Look it over, save it as .3dbd, then export PDF, DXF, DWG or SVG as for any drawing.\n- Modelled threads, tapped holes, chamfers on curved faces and tapers are written as text; that text does not follow later changes to the model.\n- When the self-check finds something not dimensioned, the message says how many items.\n- The general tolerance in the title block comes from Options ("General tolerance of an automatic drawing", for example ISO 2768-m); left blank, it stays empty and the drawing check says so. The other title block fields are not filled in. Dimensions may repeat or be crowded; adjust them.\n- With "Unspecified tolerances of new drawings" set in Options, the drawing starts with them (see the help of New Drawing).\n- If you change the part while it is being made, the result is not used.',
  'help.autoDrawing.keywords': 'automatic drawing one click dimensions PDF unspecified tolerances',
  'help.autoDrawing.see': 'new-drawing concept.drawing-dimensions save-as',
  'help.generateAssembly.summary': 'Writes a derived part file for each body of the part, then an assembly made of them (save the part first).',

  'help.generateAssembly.body':
    'Writes a derived part file for each body of the part, and then makes the assembly built from them; it takes a multi-body part (a jig master model, for example) apart into parts, placed already.\n\n- The part has to be saved first.\n- A derived part keeps only its source (the master model) and the body number, and the names of faces carry over from the master model; when the master model changes, generate again and it follows (it does not update live).\n- The parts list leaves out reference parts; one body of the master model is one component of the assembly.\n- Limits: no live update, and parts do not share the master model\'s rebuild.',

  'help.generateAssembly.keywords': 'generate assembly derived part body master model jig',

  'help.generateAssembly.see': 'new-assembly insert-component bom',
  'help.designMating.summary': 'Locks a solid (an imported STEP, for example) as the reference, lets you model the part that mates with it in the same part file, and then splits them into an assembly.',

  'help.designMating.body':
    'Right-click a body in the FeatureManager tree, or a face of a solid in the graphics area, and choose Design Mating Part….\n\n- A part never saved, or with unsaved changes, is saved first; cancelling does nothing.\n- The body becomes a **locked reference** (the tree shows "(reference)(locked)"). This is one step: one Undo takes it back.\n- No feature changes a locked body: a boss beside it is not joined to it but becomes a new body, "Mating part 1" (then "Mating part 2" …); a cut or a combine that passes through it leaves it as it is; a feature that would change it directly (a fillet, Move Face, Delete Body, the main body of a Combine …) fails and says why. It can still be used for Convert Entities, measuring and interference checks, and as a tool body that a Combine subtracts (for a socket).\n- To model: sketch on a planar face of the reference, choose Convert Entities and pick that face: its outline and holes go into the sketch at once; extrude it and that is the mating part.\n- The top left of the graphics area shows "Design mating part: reference … is locked" and a Generate Assembly button; press it when you are done. Unsaved changes are saved first, then each body becomes a component and the reference is left out of the parts list.\n- To stop locking the body, right-click it in the tree and choose Unlock.\n\nYou can also select a solid body or its face and choose Design Mating Part from the Tools menu. New locks preserve the machining history already present and protect the body from later features. Legacy file locks keep their existing semantics.',

  'help.designMating.keywords': 'design mating part mating reference locked STEP import convert entities generate assembly jig socket',

  'help.designMating.see': 'generate-assembly import-step combine',
  'help.importStepAssembly.summary': 'Reads a STEP assembly and splits it into part files and an assembly.',

  'help.importStepAssembly.body':
    'Reads a STEP assembly and keeps its structure: a .3dbx for every part and a .3dba for every sub-assembly.\n\n- After you pick the STEP file the program says how many parts and sub-assemblies there are and asks for a folder to put the converted files in (each time; it needs write access); allow it when the browser asks.\n- The folder gets the part files, and an "assemblies" folder when there are sub-assemblies; positions and face colors are kept.\n- Component names are "file name + number", not the names in the STEP file.\n- A file that AP203 has merged into a single solid reads as one part.',

  'help.importStepAssembly.keywords': 'import step assembly structure parts sub-assemblies colors',

  'help.importStepAssembly.see': 'import-step export-step new-assembly',
  'help.returnAssembly.summary': 'Goes back from the part being edited to the assembly that opened it.',

  'help.returnAssembly.body':
    'Goes back from the part being edited to the assembly it was opened from.\n\n- It works only when you opened a part from an assembly to change it.\n- When the part has been changed and saved, the component is updated on returning to the assembly.\n- Save the changes to the part first, so that the assembly can read them.',

  'help.returnAssembly.keywords': 'return to assembly open part edit part',

  'help.returnAssembly.see': 'open insert-component new-assembly',

  'help.finishPartEdit.summary': 'Finishes editing a part in place in the assembly and goes back to it.',

  'help.finishPartEdit.body':
    'Finishes editing a part in place and goes back to the assembly.\n\n- If the part has unsaved changes it asks first; cancelling keeps the edit and the changes.\n- Going back rebuilds the assembly once, and reads again only the part that was edited.\n- Mates broken by the part change are listed; the assembly still builds.\n- While the part is edited, the assembly\'s selection, placement and mates are locked.',

  'help.finishPartEdit.keywords': 'finish edit part in place return to assembly rebuild mate',

  'help.finishPartEdit.see': 'return-assembly open-component mate',

  // ---------------------------------------------------------------- tools
  'help.equations.summary': 'Defines global variables and expressions that dimensions and feature values can use.',

  'help.equations.body':
    'Defines global variables and expressions that dimensions and feature values can use. Leave the sketch first (it is grayed while a sketch is edited).\n\n- "Global variables": type a name and an expression in the bottom row (w and 30, for example) and press "Add"; dimensions can then say w*2. Change the expression of a variable and every dimension that uses it follows at once.\n- The "Sketch dimensions" table lists the dimensions of each sketch, and a number can be changed into an expression right there.\n- A wrong expression (w*, for example) is marked invalid, the bottom of the window says the expression is incomplete, and the model keeps its last size.\n- A circular reference (b uses a, a uses b) is refused and the route around the circle is given (circular reference: b → a → b).\n- When a variable is renamed, the expressions that use it are changed to the new name.\n- The number boxes of feature panels can hold expressions too (a depth of h/2, with "= 7.5 mm" beside the box); file properties can be used as well: property(\'thickness\').\n- A dimension in a sketch that comes from an expression is shown like Σ60.',

  'help.equations.keywords': 'equations global variables expressions parameters dimension reference',

  'help.equations.see': 'properties sketch concept.property-manager',
  'help.appearance.summary': 'Sets the color of the part, a body, a feature or a face; a face beats a feature, then a body, then the part.',

  'help.appearance.body':
    'Gives a color to the part, a body, a feature or a face. First click a face in the view (or select something in the tree), then press this command.\n\n- "Color applies to": the whole part, a body, a feature or a face; pick the color with the swatch beside "Color" and press "Apply"; the "Colored" list shows what has been set and "Remove color" takes one away.\n- Priority: face > feature > body > part; the faces made by patterns and mirrors carry the color of the same feature.\n- Tick "With colors" when exporting STEP and they go out with it.',

  'help.appearance.keywords': 'appearance color paint face feature body',

  'help.appearance.see': 'export-step properties',
  'help.options.summary': 'System options: interface language, autosave, the template of New Part, what can be picked at the start, the filter bar; kept in this browser, not in the part file.',

  'help.options.body':
    'System options: the interface language, autosave, the template for new parts, the elements that can be picked at the start, the filter bar, and sketch snaps. They are kept in this browser, not in the part file.\n\n- Interface language: Traditional Chinese or English; it takes effect at once (some of the assembly screens and the content of the demo part are still in Chinese).\n- Autosave: on or off, and "seconds after the last change" (5 at first).\n- "Template used by New part": blank, carbon steel, aluminium, plastic, CNS drawing.\n- Elements that can be picked at the start: "All" or one kind (faces, edges, vertices, planes); with one kind chosen, the "Selection filter" starts with only that kind pickable.\n- Selection filter bar: whether it shows at the start (F5 toggles it in the graphics area at any time, like the SolidWorks toolbar).\n- Sketch snaps: the master switch and each kind (end points, midpoints, nearest point on a curve, quadrants, intersections, tangent, perpendicular foot, horizontal and vertical points, the extension of a line, edges and vertices of the model, grid, angle), the grid spacing and the angle step; grid and angle are off at first. See "Sketch snaps and inference".',

  'help.options.keywords': 'system options language autosave template selection sketch snap settings',

  'help.options.see': 'concept.sketch-snaps new-part-template save',
  'help.shortcuts.summary': 'Shows and changes the shortcut key of each command.',

  'help.shortcuts.body':
    'Shows and customizes the keyboard shortcut of every command.\n\n- Click the cell to the right of a command, press the key combination you want (Ctrl+Shift+E, for example) and press "Close"; from then on that combination runs the command.\n- "Restore defaults" changes everything back.\n- Undo is Ctrl+Z, redo is Ctrl+Y; F1 opens the help.',

  'help.shortcuts.keywords': 'shortcuts keyboard keys hotkey customize',

  'help.shortcuts.see': 'undo redo concept.overview',
  'help.measurePart.summary': 'Measures distances and angles between the points, edges and faces you pick; press again to end.',

  'help.measurePart.body':
    'Measures distances and angles between the points, edges and faces picked on the part; press it again or "Done" to finish.\n\n- Click elements in the 3D window; picking another starts over, and picking an element again takes it off.\n- One element: a face gives its area, an edge its length, a circle its radius and diameter, a vertex its coordinates. Two elements: the shortest distance (0 when they touch), with ΔX, ΔY, ΔZ for two vertices; the angle is the acute one (0 to 90 degrees).\n- The units are mm and degrees.\n- STL reference meshes can be measured too (a mesh has no faces or edges of its own: they are found from its triangles). In element mode, click a flat region for a mesh plane (normal, area), a hole\'s rim for a mesh circle (centre, diameter, axis), or near a corner of an outline for that point. In point mode the pointer snaps to the mesh\'s corners, circle centres, middles of straight outline runs, outline edges and points of its surface. The table says how many mesh points the plane or circle was found from and how far the farthest is from it: that is how finely the STL was made. A large mesh takes some seconds to prepare the first time; until then it offers nothing to pick.',

  'help.measurePart.keywords': 'measure part distance angle area radius coordinates STL mesh hole centre normal',

  'help.measurePart.see': 'measure-assembly physical-part check-part',
  'help.draftAnalysis.summary': 'Analyses the draft angle of each face against the pull direction and colors the faces.',

  'help.draftAnalysis.body':
    'Analyzes the draft angle of each face against the pull direction and colors the graphics area, to see whether a plastic part has enough draft.\n\n- The window\'s settings: "Pull direction (the way the mold opens)" (+Z at first, so make the shell on the front plane with the opening toward you), "Required draft angle (degrees)", "Reverse direction", "Use the normal of the selected plane" (click a plane in the view first).\n- The angle is defined as the angle between the face normal and the direction, less 90°; a positive value means the part can be released along that direction.\n- The result table classifies: positive draft, negative draft, needs draft (less than required), straddling, cannot be sampled, each with the number of faces and the area; the "Faces" list gives the smallest to the largest angle.\n- "Reverse direction" swaps the classes. "Close" removes the colors. It colors the same faces as "Undercut analysis", so only one is open at a time.\n\nVerified example: a straight-walled shell of 60 × 40 × 30, wall 2, open at the top, direction +Z: positive draft 2 faces (2400 mm²), negative draft 1 face (2400), needs draft 8 faces (11152 mm²), straddling 0.',

  'help.draftAnalysis.keywords': 'draft analysis mold release angle plastic direction',

  'help.draftAnalysis.see': 'undercut-analysis draft thickness-analysis',
  'help.undercutAnalysis.summary': 'Finds the faces that are blocked at both ends along the pull direction (undercuts).',

  'help.undercutAnalysis.body':
    'Finds the faces that are hidden at both ends along the pull direction (undercuts), which the mold cannot release and which need a side core.\n\n- The window\'s settings: the direction (along the opening at first); the result table lists the number and area of undercut faces; the "Faces" list gives for each face the share seen from above, from below or from neither.\n- The classes: undercut (needs a side core), seen only from above, seen only from below, seen from both (walls along the direction, which need draft).\n- Turn the direction to the direction of a hole and the wall of the hole is no longer an undercut. A part with no undercut shows an undercut area of 0.\n- The window gives the number of triangles, the number of sample points and the milliseconds used.\n- It colors the same faces as "Draft analysis", so only one is open at a time; the direction carries over when the other is opened.\n\nVerified example: the shell (60 × 40 × 30, wall 2) with a hole through it sideways: the wall of the hole, 753.98 mm², is the only undercut; the shell without the hole has 0 undercut faces, 6 faces seen only from above (7552 mm²), 1 only from below and 4 from both.',

  'help.undercutAnalysis.keywords': 'undercut analysis side core mold direction hole',

  'help.undercutAnalysis.see': 'draft-analysis thickness-analysis shell',
  'help.thicknessAnalysis.summary': 'Measures the wall thickness of each face along its inward normal and shows the thinnest and thickest places.',

  'help.thicknessAnalysis.body':
    'Measures the wall thickness of each face along the inward normal and marks places that are too thin or too thick.\n\n- The window\'s settings: "Minimum wall thickness (mm, blank = no limit)" and "Maximum wall thickness"; it recalculates when they are filled in; both have to be numbers above 0 with the minimum not above the maximum, otherwise they are marked invalid and it says why.\n- The result table classifies: within limits (green), too thin (red), too thick (blue), no face opposite to measure, cannot be sampled; it also lists "the thinnest place", "the thickest place" and "Faces (least / median / greatest mm)".\n- The thickness is the distance along the inward normal to the face opposite; for the faces of the rim at the opening it is the height of the whole wall, so they count as too thick (it is their distance, not a wall thickness).\n- SolidWorks may define thickness differently; note the difference when comparing with it.\n\nVerified example: the shell of 60 × 40 × 30 with walls of 2, minimum 1 and maximum 4: 10 faces are within limits, the rim faces at the opening are too thick, and the thinnest place is 2 mm; with the minimum changed to 3, the ten faces become too thin.',

  'help.thicknessAnalysis.keywords': 'thickness analysis wall thin thick plastic measure',

  'help.thicknessAnalysis.see': 'draft-analysis undercut-analysis shell',
  'help.cavityDistribution.summary': 'Displays the internal cavity distribution and volume with a transparent shell, colored bodies, and leader callouts.',

  'help.cavityDistribution.body':
    'Isolates internal closed cavities created by cuts and subtraction features, displaying individual and total volumes.\n\n- The window lists every identified cavity name, color swatch, individual volume, and total volume.\n- The 3D graphics view displays a transparent shell with colored cavity bodies and leader callouts anchored to their geometric centers.\n- Check “Show cavities only (hide the solid)” to remove the solid and its edges and see the cavities alone; the hidden solid cannot be picked. Clearing the box or closing the window brings it back.\n- For imported bodies without a feature history (STEP), cavities connected to the outer surface through openings are discovered from the geometry itself.\n- A void fully enclosed in material with no opening to the outer surface is not listed.\n- If no closed cavities are found, the window displays a notice that no cavities could be shown.',

  'help.cavityDistribution.keywords': 'cavity distribution internal volume subtraction cut mold',

  'help.cavityDistribution.see': 'physical-part check-part',
  'help.checkPart.summary': 'Checks the geometry: whether it passes the validity check, whether the shell is closed (no open edges) and whether the volume is positive.',

  'help.checkPart.body':
    'Checks the model geometry of the part: the solids, the faces, the faulty faces, the open edges and the volume.\n\n- "Has a problem" means: the OCCT validity check did not pass, the shell is not closed (an open edge that belongs to one face only), or the volume is zero or negative.\n- Imported STEP files and repaired models need it most; the numbers of the faulty faces are listed.\n- A sound part shows "1 part in all, all fine".',

  'help.checkPart.keywords': 'check geometry validity open edges shell volume',

  'help.checkPart.see': 'check-assembly import-step physical-part',
  'help.physicalPart.summary': 'Sets the material and works out mass, center of mass and moments of inertia.',

  'help.physicalPart.body':
    'Sets the material and works out the mass, volume, surface area, center of mass and moments of inertia of the part.\n\n- First choose the material in Tools → File properties (carbon steel, cast iron, stainless 304, aluminium 6061 and 7075, copper, brass, titanium, ABS, PC, nylon PA6, POM, PP, acrylic) or choose "Custom…" and type the density (g/cm³). Mass = volume × density, reference bodies left out.\n- The window lists the mass, volume, surface area, center of mass, moments of inertia (about the center of mass, along the axes) and the principal moments (smallest first) with their directions.\n- Units: mass g, volume mm³, surface area mm², center mm, moments g·mm².\n- The densities of the built-in materials are round values for common grades; use "Custom" for other grades.\n- Accuracy: the volume is always exact. The center of mass and the moments of inertia are integrated when this window opens, which takes seconds on a part with spline surfaces; meanwhile it says "Computing…". On closed spline surfaces the surface area can currently be about 2% off; keep that in mind when you estimate coating and the like.\n\nWorked by hand: a block of 40 × 30 × 10 has a volume of 12000 mm³ and, in carbon steel (7.85 g/cm³), a mass of 94.20 g.',

  'help.physicalPart.keywords': 'physical properties mass material density center of mass inertia',

  'help.physicalPart.see': 'properties physical-assembly check-part',
  'help.properties.summary': 'Edits the file properties (part number, supplier, description…), which the bill of materials reads.',

  'help.properties.body':
    'Edits the file properties: material, display and export quality, custom properties (part number, vendor, description …). The command is grayed while a sketch is edited; leave the sketch first.\n\n- Material: choose from the list (carbon steel, cast iron, stainless 304, aluminium 6061 and 7075, copper, brass, titanium, ABS, PC, nylon PA6, POM, PP, acrylic) or "Custom…" and type the density (g/cm³); after that the window shows "Mass: … g" and the status bar gains a mass (mass = volume × density).\n- Display and export quality: fine or coarse, which sets how fine the mesh is (display and STL).\n- Custom properties: in the bottom row type a name and a value (Thickness and 4mm, for example) and press "Add". Dimensions and feature values can refer to it as property(\'Thickness\'); the parts list reads "Vendor" and "PartNo".\n\nWorked by hand: a block of 8000 mm³ in carbon steel (7.85 g/cm³) has a mass of 62.80 g.',

  'help.properties.keywords': 'file properties material density quality custom part number vendor',

  'help.properties.see': 'equations physical-part bom',

  // ---------------------------------------------------------------- features
  'help.sketch.summary': 'Makes a sketch on the selected plane, coordinate system or face and enters it.',
  'help.sketch.body':
    'Click a plane in the tree (or a flat face in the graphics area), then press Sketch. In the sketch:\n\n- Every sketch has a horizontal axis and a vertical axis through the origin (red dashed lines across the view): click one to add collinear, parallel, perpendicular, tangent, coincident (a point on the axis), symmetric (as the line of symmetry) or intersection, to dimension a point to it or the angle of a line to it, or to use it as a mirror line or a revolve axis, with no centerline drawn. An axis cannot be dragged or deleted, and cannot take horizontal, vertical, equal or midpoint.\n- The left panel shows the sketch state: fully defined, under defined (N degrees of freedom left) or over defined. Blue entities are under defined, black ones fully defined, red ones in conflict. When under defined, the panel lists the entities that can still move and what of them moves (a point that moves freely or slides along one direction, or a circle whose radius is not set); click a row to select that entity, and Select all selects every under-defined one. Entities can share the same freedom, so the counts of the rows do not add up.\n- Draw with the tools of the Sketch tab, dimension with Smart Dimension, and add relations to the selected entities in the panel.\n- While a sketch is edited, Equations and File Properties are gray; after leaving it, change a dimension in the "Sketch dimensions" table of the Equations window.\n- To make a feature from the sketch its outline has to be closed; "Check sketch for feature" in the panel lists open end points, and a larger gap tolerance repairs them in one click.\n- The origin and the x direction of a sketch can be taken from the model: right-click the sketch in the tree and choose Edit Sketch Plane, then in Sketch Attachment click a model vertex or a reference point for the origin (it falls on the plane along the plane normal) and a straight edge or a reference axis for the x direction (projected onto the plane). The plane stays and so do the coordinates of the entities, so the whole sketch moves with the new origin and direction; Reverse X turns x and y half a turn; clearing a box goes back to the axes the plane gives. An x direction square to the sketch plane (it projects to a point) is refused.\n- Select lines, circles or arcs (several at once) and press Fix in the panel to hold each of them whole where it is: a line holds both ends, a circle its center and radius, an arc its center, its start and the direction of its end. Each gets its own Fix, and one undo takes them all. A dimension added afterwards would over define the sketch; a held curve cannot be moved, rotated or scaled, and a copy does not take the Fix with it.\n- A distance between a circle or an arc and a point, a line, or another circle or arc has an Arc condition in its dimension row: Center is the default, Nearest measures between the two nearest points, Farthest between the two farthest (an arc is measured as the whole circle it lies on). Switching puts the value now measured in the dimension, so nothing jumps, and the dimension line is drawn between those two points. Two that cross (a circle across a line too) have no nearest, and a center that coincides with the other end has no farthest: both are refused with the reason.',
  'help.sketch.keywords': 'sketch enter fully defined under defined over defined open end point gap tolerance sketch attachment origin x direction fix arc condition nearest farthest',
  'help.sketch.see': 'exit-sketch tool-dimension concept.sketch-snaps extrude',

  'help.offsetSketch.summary': 'Sketches on a plane offset from the selected one: confirm the reference plane and the sketch opens.',
  'help.offsetSketch.body':
    'Pick a datum plane or coordinate system in the tree, or a planar face in the graphics area, and press "Offset Sketch" on the Sketch tab: set the distance and confirm, and the offset plane is made and its sketch opens on it. With nothing picked the front plane is the one offset from.\n\n- The distance starts at the value confirmed last time (10 mm the first time).\n- The command makes a real reference-plane feature that sits before the sketch in the tree: change its distance later and the sketch, and the features built on it, move with it.\n- When the plane lies beyond the rollback bar and the last rebuild never found it, the command waits for the rebuild that does; if none comes it says why and puts nothing in the tree.\n- Cancelling makes neither the plane nor the sketch.',
  'help.offsetSketch.keywords': 'offset datum plane distance sketch plane',
  'help.offsetSketch.see': 'sketch ref-plane exit-sketch',

  'help.angleSketch.summary': 'Sketches on a plane at an angle to the selected one: pick an edge or axis to turn about, then confirm.',
  'help.angleSketch.body':
    'Pick a datum plane or coordinate system in the tree, or a planar face in the graphics area, and press "Angle Sketch" on the Sketch tab: a plane turned to an angle (45° by default) is made and its sketch opens.\n\n- "Rotation axis" has to be filled: click a straight edge or a datum axis in the graphics area, or use the axis buttons of the panel; confirming without it says what is missing.\n- The angle is measured from the plane that was picked: 0° is parallel to it, 90° perpendicular.\n- As with "Offset Sketch" the reference-plane feature stays in the tree, so the angle and its references can be changed later.\n- A sketch on a slanted face no longer needs the plane made first and then found in the tree.',
  'help.angleSketch.keywords': 'angle tilted datum plane rotation axis sketch plane',
  'help.angleSketch.see': 'sketch offset-sketch ref-axis ref-plane',

  'help.sketchPicture.summary': 'Lay a PNG or JPEG image in the plane of a sketch to trace over.',

  'help.sketchPicture.body':
    'While a sketch is edited, press "Sketch Picture…" and pick an image (for example a standard view saved from eDrawings): it is laid in the plane of the sketch as a background to trace.\n\n- A picture is only a background: it takes no part in the profiles, relations or dimensions of the sketch, it is not a feature of the part, and it is shown only while this sketch is edited.\n- The panel changes its centre, size, turn and opacity; changing the width keeps the proportions.\n- "Scale from two points": click two points on the picture and type the real distance between them (for example a length measured in eDrawings): the picture grows or shrinks about the first point to the right size.\n- The image is kept in the part file as it was (PNG or JPEG), and goes when the picture is deleted unless another picture uses it.\n- How exact the tracing is depends on the resolution of the image and where you click; put the measured numbers on the sketch as dimensions.',

  'help.sketchPicture.keywords': 'sketch picture trace background image scale eDrawings',

  'help.sketchPicture.see': 'sketch tool-line tool-dimension',

  'help.sketchDxf.summary': 'Bring the lines, arcs, circles, ellipses, splines and texts of a DXF drawing into the sketch being edited.',

  'help.sketchDxf.body':
    'While a sketch is edited, press "Import DXF…" and pick an ASCII DXF file. The dialog shows its unit, its extent and how many entities each layer has; tick the layers to import (a layer such as the centre lines can come in as construction geometry) and press "Import": everything is added in one step, and one undo takes it back.\n\n- Read: lines, circles, arcs, ellipses, polylines (with bulges as arcs), splines, points, text and multiline text; blocks are expanded (nested, scaled, turned, mirrored, in arrays). Dimensions, hatches and the like are not imported and are counted after the import; paper space is not imported.\n- The unit is turned into mm by the file\'s $INSUNITS; a file that does not say its unit is imported in mm, and the dialog asks you to check the size by its extent.\n- Exact: lines, circles, arcs, whole ellipses, splines that are not rational (as Bézier pieces). Approximated (at most 0.001 mm off, said after the import): part of an ellipse, a rational spline, an arc scaled unevenly by a block. A spline given only by fit points cannot be reproduced exactly and is not imported.\n- Ends closer than a millionth of the drawing\'s size become one point, so an outline can be extruded or cut straight away; no other relation is added, and the sketch stays under-defined: add dimensions or "Fix" yourself.\n- An entity with a value that makes no sense (not a number, radius 0, length 0, not in the XY plane) is not imported and never changed; why is said, one by one, after the import. A file with more than 5000 curves, or whose blocks expand to too much, is not imported at all.\n- Binary DXF and DWG are not read: save as ASCII DXF in the CAD program first.',

  'help.sketchDxf.keywords': 'DXF import drawing layers AutoCAD 2D sketch construction',

  'help.sketchDxf.see': 'sketch sketch-picture tool-dimension',

  'help.extrude.summary': 'Pulls the selected sketch out to a thickness and adds it to the part.',
  'help.extrude.body':
    'Select a sketch, then press this command. In the panel:\n\n- End condition: blind, mid plane, through all, up to a face, up to next, up to a vertex, up to a body, offset from a surface.\n- Reverse direction, draft (with "draft inward"; an outline with splines or ellipses can be drafted too, the wall of a spline within 1e-7 mm of the exact draft; when the draft would close a hole, a round corner or a spline that bends tighter than the inset before the end, it says how far each side moves in and refuses), direction 2 (pull the other way too), thin feature (only a wall of the given thickness; inward, mid plane or two different thicknesses).\n- When the sketch has several closed regions, the "Selected contours" list lets you take only some of them (at least one stays).\n- When the lines of the sketch cross, branch or end loose, the list has every area they enclose, and "Pick on the canvas" lets you click them; hold Ctrl to add one, and areas side by side become one. When an area is not found after the sketch is changed, or it is not certain which it is, the feature fails and asks you to choose again. A sketch with text does not list such areas.\n- Merge result: when checked it joins the bodies it touches, otherwise it is a new body.\n\nChecked examples: a 20 × 10 rectangle, depth 10, is 2000 mm³; with a 3° outward draft about 2160.89; direction 2 with depth 4 is 2800; a thin wall of 2 inward is 1040.',
  'help.extrude.keywords': 'extrude boss base end condition thin draft direction 2 through all up to next vertex body offset',
  'help.extrude.see': 'extrude-cut sketch concept.property-manager',

  'help.revolve.summary': 'Turns the sketch around a centerline and adds it to the part.',

  'help.revolve.body':
    'Select a sketch, then press this command. The sketch needs a line to turn about (usually a centerline), with the profile drawn on one side of it; with no centerline, a sketch lying wholly on one side of its vertical (or horizontal) axis turns about that axis.\n\n- Axis: the list holds the lines of the sketch (centerlines and ordinary lines) and the horizontal and vertical axes of the sketch.\n- Type: a given angle (turned from the sketch plane in one direction) or mid plane (the angle is shared between the two sides); "Reverse direction" turns the other way.\n- The angle is 360° at first; less than 360° gives a part of the turn.\n- The thin feature, the selected contours and "Merge result" work as they do for an extrusion.\n- A profile that is not closed makes the feature fail with the reason (no closed profile to turn).\n\nWorked by hand: a rectangle 10 wide and 20 high with one side on the axis, turned 360°, is a cylinder of radius 10 and height 20: π × 10² × 20 = 6283.19 mm³; turned 90° it is a quarter of that, 1570.80 mm³.\n\nThe angle handle on the model can be dragged, and the model follows. Crossing the sketch plane reverses the turn, one full turn at most. With mid-plane the whole angle is dragged. A value set by an expression or with a unit cannot be dragged.',

  'help.revolve.keywords': 'revolve boss base centerline axis angle lathe turn',

  'help.revolve.see': 'revolve-cut sketch extrude concept.property-manager',
  'help.sweep.summary': 'Sweeps a profile sketch along a path drawn in another sketch and adds it to the part.',

  'help.sweep.body':
    'First draw two sketches: the profile (one closed outline) and the path (one connected open chain of lines and arcs, one end of which lies on the plane of the profile). Select the profile sketch, press this command, and choose the path sketch in the panel.\n\n- The sweep starts at the end of the path that lies on the profile plane, and the angle between profile and path stays the same.\n- When the profile has holes, the result is the outline swept less the holes swept (a pipe is two concentric circles).\n- "Selected contours" and "Merge result" work as they do for an extrusion.\n- A closed path cannot be used (the volume comes out as 0) and it says why; a result that is not a valid solid is explained too.\n\nThe path can also be a helix curve (for a spring): choose it in the path list of the panel. The profile makes a screw motion along the helix, keeping its place and angle to the helix axis, so the wire of a spring does not twist; cylindrical, tapered and flat spiral helixes all work. One end of the helix must lie on the plane of the profile (for example a helix on the top plane starting on the X axis, and the profile on the front plane centred on that start). When neighbouring turns would meet (the profile is as wide along the axis as the pitch, or for a spiral as wide across it) or the profile reaches the axis, the feature fails and says why rather than trying.\n\nWorked by hand: a helix of radius 10, pitch 5 and 4 turns with a circle of radius 1 as the profile: π·1²·2π·10·4 = 789.57 mm³ (Pappus, measured to 1e-8); the same helix as a cut wholly inside a rod of radius 12 and length 50 takes exactly 789.57 mm³ away.\n\nWorked by hand: a profile of 4 × 6 and a straight path of 40: 24 × 40 = 960 mm³; a path of a line of 30, a quarter arc of R10 and a line of 20 up, the profile on the path: 24 × (30 + 15.708 + 20) = 1577.0 mm³ (the area of the profile times the length of the path).\n\nThe path can also be a projected curve: choose it in the path list of the panel. Its pieces must join end to end into one open line, one end of which lies on the plane of the profile; the profile follows the curve and keeps its angle to it, as along a sketch path. A curve projected onto a whole cylinder is two separate lines, front and back: the sweep says how many there are and is not made, so pick the faces of one side only. A closed projected curve cannot be used either.\n\nWorked by hand: the line y = 10 on the front plane, projected onto a half cylinder of radius 20 about the Y axis, from x = 0 to 15, is an arc of 20·asin(15/20) = 16.961; a circle of radius 1 on the right plane at the start of the curve: π·1²·16.961 = 53.285 mm³ (measured to 1e-14).',

  'help.sweep.keywords': 'sweep profile path pipe tube bend',

  'help.sweep.see': 'sweep-cut sketch loft',
  'help.loft.summary': 'Makes a shape that changes from one profile sketch to the next, and adds it to the part.',

  'help.loft.body':
    'First sketch a section on each of several planes (one closed outline each, without holes), with two profile sketches available, press this command directly. It starts with the latest two sketches, or the preselected sketch as the last section. Add others in order from the design tree or with "Add section…".\n\n- The list of sections runs from the first to the last; "Move up", "Move down" and "Remove" change it.\n- The faces pass smoothly through all the sections; with two sections they are ruled.\n- Where the outlines start and which way they run need not match; the kernel pairs them.\n- The sections may have different numbers of edges (a square to a circle works).\n- A result that is not a valid solid makes the feature fail with the reason.\n\nWorked by hand: two 10 × 6 rectangles 20 apart make a prism of 1200 mm³; 20 × 20 to 10 × 10 over 20 is a pyramid frustum (20/3) × (400 + 200 + 100) = 4666.67 mm³; a circle of radius 5 to a circle of radius 2 over 20 is a cone frustum π × 20/3 × (25 + 10 + 4) = 816.81 mm³.',

  'help.loft.keywords': 'loft sections frustum transition blend',

  'help.loft.see': 'loft-cut sweep sketch',
  'help.rib.summary': 'Grows a rib of the given thickness from a sketch line, in the middle of the line or to one side.',

  'help.rib.body':
    'Draw one straight line in a sketch, select the sketch and press this command: the line, given a thickness, becomes a wall that grows from the line, in the plane of the sketch and square to the line, as far as the body, and joins it.\n\n- Rib thickness; "Thickness position": both sides (about the sketch plane), one side of the sketch normal, or the other.\n- "Reverse direction" changes the way the wall grows. The program does not choose the direction: when the wall cannot reach the body it says to reverse.\n- Put the sketch on a plane square to the plate; the position of the line is the top edge of the rib.\n\nWorked by hand: a plate of 40 × 40 × 10, the line 15 above the plate, 20 long, thickness 4: 16000 + 15 × 20 × 4 = 17200 mm³.',

  'help.rib.keywords': 'rib web gusset reinforcement thickness reverse',

  'help.rib.see': 'extrude sketch concept.property-manager',
  'help.extrudeCut.summary': 'Pulls the selected sketch out and removes it from the part.',

  'help.extrudeCut.body':
    'Select a sketch, then press this command. It works like Extruded Boss/Base, except the shape that is pulled out is taken away from the part.\n\n- A cut goes into the material by default (against the sketch normal); tick "Reverse direction" to go the other way.\n- The end conditions, draft, direction 2, thin feature and the selected contours work as they do for an extrusion.\n- Through all cuts all the way through; a given depth cuts only that deep.\n- With "Keep Inside the Contour" the material within the reach of the end condition stays where it is inside the contour and what is outside the contour there is taken away; the material beyond that reach is left as it is (the other side of the sketch plane included). A draft leans the contour, so what stays within the reach is the part the taper leaves.\n\nWorked by hand: a 40 × 30 × 10 block, a 10 × 10 square sketched on the top face and a depth of 4: 12000 − 400 = 11600 mm³; through all: 12000 − 1000 = 11000 mm³; keeping the material inside the contour: through all leaves 10 × 10 × 10 = 1000 mm³; a depth of 4 leaves the 6 × 40 × 30 = 7200 mm³ below it as it is and 10 × 10 × 4 = 400 mm³ of the 4 mm above it, 7600 mm³ in all.',

  'help.extrudeCut.keywords': 'cut extruded cut remove through all depth slot pocket',

  'help.extrudeCut.see': 'extrude sketch hole concept.property-manager',
  'help.revolveCut.summary': 'Turns the sketch around a centerline and removes it from the part.',

  'help.revolveCut.body':
    'Select a sketch, then press this command. It works like Revolved Boss/Base, except the revolved shape is taken away from the part; use it for grooves, cone-shaped holes and shoulders.\n\n- The axis, the type, the angle and "Reverse direction" work as they do for a revolved boss.\n- The revolved shape has to touch the part to cut anything.\n\nWorked by hand: a cylinder of radius 10 and height 20 (6283.19 mm³), a rectangle 5 wide and 20 high sketched against the axis and turned 360° as a cut leaves a tube with a bore of radius 5: π × (10² − 5²) × 20 = 4712.39 mm³.\n\nThe angle handle on the model can be dragged, and the model follows. Crossing the sketch plane reverses the turn, one full turn at most. With mid-plane the whole angle is dragged. A value set by an expression or with a unit cannot be dragged.',

  'help.revolveCut.keywords': 'revolve cut groove bore lathe remove',

  'help.revolveCut.see': 'revolve extrude-cut sketch concept.property-manager',
  'help.sweepCut.summary': 'Sweeps the profile along the path and removes it from the part.',

  'help.sweepCut.body':
    'Works like Swept Boss/Base (one profile sketch, one path sketch), except the swept shape is taken away from the part; use it to cut a curved slot or hole.\n\n- One end of the path has to lie on the plane of the profile; the sweep starts there.\n- The swept shape has to touch the part to cut anything.\n- A profile with holes: the shape swept by the outline, less the shape swept by the holes, is what is removed.',

  'help.sweepCut.keywords': 'swept cut remove path curved slot',

  'help.sweepCut.see': 'sweep loft-cut extrude-cut',
  'help.loftCut.summary': 'Makes a shape between two or more profiles and removes it from the part.',

  'help.loftCut.body':
    'Works like Lofted Boss/Base (sections added in order), except the shape is taken away from the part.\n\n- Each section is one closed outline of a sketch, without holes; the list of sections can be put in order.\n- The lofted shape has to touch the part to cut anything.',

  'help.loftCut.keywords': 'loft cut remove sections',

  'help.loftCut.see': 'loft sweep-cut extrude-cut',
  'help.thread.summary': 'Sweeps a tooth profile sketch along a helix around an axis, cutting or adding to the part.',

  'help.thread.body':
    'Draw a closed tooth profile sketch on a plane through the axis, select the sketch and invoke this command.\n\n- Thread Axis: Pick a cylindrical face, conical face, datum axis, or sketch line as the helical axis.\n- Operation: Cut (remove thread grooves) or Boss (add thread crests).\n- Pitch: Axial distance between adjacent crests; supports expressions.\n- Starts: Single-start (1), double-start (2), or multi-start threads.\n- Hand: Right-hand (RH) or Left-hand (LH).\n- Length: Axial length of the thread sweep (empty for automatic profile-derived length).\n- Taper: Half-angle for conical threads (default 0° for cylindrical).\n- Start Phase: Angular phase offset in degrees.\n- Reverse: Flips the axial progression direction.\n\nBoth ends are flat cut; the thread starts at the axial plane of the profile sketch.',

  'help.thread.keywords': 'thread pitch lead starts helix helical internal external tap',

  'help.thread.see': 'revolve revolve-cut sweep extrude-cut',

  'help.knurl.summary': 'Rolls a straight, helical or diamond knurl into a cylindrical face.',

  'help.knurl.body':
    'Pick an axis (a cylindrical face, a straight edge or a reference axis) and the blank diameter, type how many grooves go round and how deep they cut, and press ✔.\n\n- Pattern: straight grooves run along the axis, helical ones wind one way, diamond is both hands crossing (the usual knurl).\n- Blank diameter: the knurled outside diameter the drawing gives. The ridges reach it and the V grooves cut in from it, so the body has to be that size on that axis already; when the grooves cut nothing away the feature fails and says so. The other way round, when the body has material outside the blank diameter where the knurl goes (a block with no cylinder, or a stretch that runs onto a larger shoulder), the grooves would be buried in it: the feature refuses that before computing anything and says so, rather than spending minutes on grooves inside the material.\n- Grooves: how many go round the circumference. It has to be a whole number, so that the pattern comes round exactly and has no seam. Circular pitch = π × diameter ÷ grooves.\n- Depth and V included angle: the spacing between neighbouring grooves limits how deep they can be (about four tenths of it at a 90° included angle); too deep is refused, with the limit in the message.\n- Helix angle: the angle of a groove to the axis for a helical or diamond knurl, usually 30°. The shallower it is, the closer the grooves come along the axis and the less deep they can be.\n- Start angle: where the whole pattern begins round the axis.\n- Reverse: measures the knurl length from the other end of the axis.\n\nA knurl is always a cut: real knurling displaces material, and this builds what a drawing means by a knurled diameter — V grooves taken out of that diameter — so STEP and 3D printing both work with it.\n\nA diamond is cut once per hand, which takes out exactly the same material as cutting the union would (body \\ (A ∪ B) = (body \\ A) \\ B). It is done in two steps because one tool holding both hands has its two sets of solids crossing one another, and OCCT does not resolve that: it leaves the faces inside the crossing in the result. That also makes a diamond slower — the second hand has to intersect every groove the first one left. The more grooves, the slower (faster than the square of the count): on a Ø20 blank 8 grooves a hand take about 12 s and 10 about 20 s, so a diamond is limited to 10 grooves a hand; for a finer knurl use helical or straight grooves. A longer knurl also takes longer at the same count.',

  'help.knurl.keywords': 'knurl diamond straight helical groove pitch blank roll',

  'help.knurl.see': 'thread revolve extrude-cut circular-pattern',

  'help.helix.summary': 'Constructs a 3D space helix or planar Archimedean spiral from a reference circle or circular edge.',

  'help.helix.body':
    'Pick a sketch with one circle or arc in it (construction geometry does not count), or a circular model edge, as the reference circle; choose a definition mode, enter the parameters and click ✔. To change the reference, clear the Reference Circle box with × and click a circular edge in the graphics area, or click a sketch in the list under the box.\n\n- Definition Modes:\n  1. Pitch and Revolution: specify pitch P and revolutions N; total height H = P × N.\n  2. Height and Revolution: specify total height H and revolutions N; pitch P = H / N.\n  3. Height and Pitch: specify total height H and pitch P; revolutions N = H / P.\n  4. Spiral: flat Archimedean spiral on the reference circle plane, given radial pitch and revolutions.\n- Start Angle: where the first turn starts, measured from the X axis of the reference circle (the X direction of the sketch).\n- Clockwise: ticked is a right-hand helix (going up the axis the angle grows by the right-hand rule); unticked is left-hand.\n- Reverse: grow along the opposite direction of the reference normal.\n- Taper Helix: the taper angle is the half-angle of a cone, from 0° up to (not including) 90°; "Taper Outward" says whether the radius grows or shrinks with height. A helix narrowing inward until it would cross the axis (the radius no longer positive) fails and says why.\n\nA sketch with two or more circles or arcs fails rather than one being picked for you; at most 1000 revolutions. The result is a curve body: each whole turn (and the part turn at the end) is an edge, with a vertex at the start, at the end and between turns, which can be picked in the graphics area; it is not a surface, and surface features such as Thicken and Knit refuse it. It can be the path of a sweep, for a spring (see Sweep).\n\nChecked examples: radius 10, pitch 5, 4 turns: the length is within 1e-4 of √((2π·N·R)² + H²); 2.75 turns end at (0, −10, 13.75); tapered 5° inward, the radius 20 up is 10 − 20·tan 5°.',

  'help.helix.keywords': 'helix spiral spring pitch revolution lead taper curve',

  'help.helix.see': 'sweep thread curve-pattern',

  'help.fillet.summary': 'Rounds the selected edges, or the edges of the selected faces.',
  'help.fillet.body':
    'Click the edges or faces to round in the graphics area (as many as you like), type the radius in the panel and press ✔. Clicking a selected one takes it away.\n\n- Pick an edge: only that edge is rounded (with the edges that continue it smoothly).\n- Pick a face: all its edges are rounded, the edges of its holes too; edges that are smooth already and the seam of a cylinder are left alone. Edges the face gets later (a slot cut into it, say) are rounded too, because each rebuild works the edges out from the face.\n- Both can be used together; an edge is rounded once.\n- When the face has no edge that can be rounded, the feature fails and says why.\n\nWith the fillet type "Face fillet" you pick no edges but two groups of faces (face set 1 and 2: choose the set first, then click faces in the graphics area); the edges where the two sets meet are rounded, convex ones take material away and concave ones (the inside corner of an L, say) add it. When the two sets share no edge the feature fails and says so (a fillet between faces that do not meet is not made yet).\n\n"Full round fillet": pick two side face sets and a center face (choose the set first, then click faces in the graphics area); the center face is replaced by a half cylinder tangent to both sides, whose radius is half the distance between the sides and is not typed. The sides have to be parallel and square to the center face, the center face a rectangle and the sides not lower than the radius; otherwise the feature fails and says why. The new cylindrical face keeps the name of the center face.\n\n"Variable radius": with the fillet type "Constant radius" and edges picked, tick "Variable radius" and each picked edge gets two control points (t = 0 is its first end, t = 1 its last end; the first end is the one with the smaller coordinates), each with a radius of its own (variables and expressions work). "Add control point" puts one in between; between two points the radius is linear. For example a ramp from R2 to R6. Control points can only sit on picked edges, the edges worked out from faces always take the constant radius; the points of an edge must include t = 0 and t = 1 and the radii must be positive, otherwise the feature fails and says why. Untick it to go back to a constant radius.\n\nChecked examples: a 40 × 30 × 12 block, the top edge 40 long from R2 to R6: 14251.21 mm³ (the same as the hand-worked integral); a 40 × 30 × 12 block, the top face, radius 2: 14282.89 mm³ (the same as picking its 4 edges; the corners are mitred); the top and the bottom: 14165.78; a radius 1.5 round on the top of a cylinder agrees with the hand calculation; face fillet: the top and one side (the edge 30 long), radius 2: 14374.25, the inside corner of an L with radius 3 adds 77.26; full round: a 40 × 30 × 20 block with the top between the front and the back: 20137.17 mm³ (radius 15).\n\nThe R handle on the model can be dragged to change the radius. The line is the round in cross-section; the model itself is updated after ✔. With "Variable radius" each control point has a handle of its own, which changes the radius there only (its position is typed in the panel); the edges without control points share one handle. A full round fillet has none. A value set by an expression or with a unit cannot be dragged.',
  'help.threadEntrance.keywords': "thread hole entrance cone chamfer countersink machining",
  'help.threadEntrance.see': 'hole chamfer',
  'help.threadEntrance.summary': "Build an editable coaxial machining cone from a selected hole mouth.",
  'help.threadEntrance.body': "Select a planar hole mouth or edges of that mouth, then choose Thread entrance cone. Native inner wires identify the mouth. The tool creates a persistent center, attached sketch and countersink, opening the existing parameter editor. Edit bore diameter, entry diameter, included angle, depth and reverse direction. A 90° included angle means 45° per side. Defaults are suggestions derived from current geometry; confirm them for your design. Confirmation is one history operation; cancellation removes the entire group. The center follows the original circular edge and entry face.\n\nFor a face with several holes, select edges of the intended hole. Missing references, outside boundaries and rims without a unique coaxial circular arc are refused; mesh coordinates never determine the axis. Finish entrances after teeth modeled by adding material.",
  'help.chamfer.summary': 'Bevels the selected edges, or the edges of the selected faces.',
  'help.chamfer.body':
    'Select the edges or faces to chamfer, choose angle-distance or distance-distance, type the values and press ✔.\n\n- With a face, the first distance is measured on the face you picked (the second on the face on the other side of the edge); "Reverse direction" swaps them. With the top face and distances 3 and 1: the top shrinks by 3 and the sides are cut 1 down; reversed, the top shrinks by 1 and the sides are cut 3.\n- With an edge, the first distance is measured on the adjacent face whose name sorts first ("Reverse direction" takes the other).\n- A face stands for all its edges, except smooth ones and seams, and for the edges it gets later.\n\nChecked example: a 40 × 30 × 12 block, the top face chamfered 2 × 2: 14130.67 mm³.\n\nThread entrance machining usually forms a cone coaxial with the thread, rather than an equal-distance chamfer along each helical edge. Sketch a coaxial center point on the entry face and use Hole Wizard → Countersink. Specify the existing minor bore diameter, entry diameter and included angle (90° means 45° per side); check drilling direction and depth so the retained thread is not drilled away. If real teeth are modeled by adding material, finish the entrance after adding the teeth. Choose dimensions from the custom profile or the specified standard, not from a guessed thread designation.\n\nThe handles on the model can be dragged: the two distances for distance-distance; the distance and the angle for angle-distance, where dragging the angle keeps the distance and the angle must be more than 0° and less than 90°. The line is the chamfer in cross-section; the model itself is updated after ✔. A value set by an expression or with a unit cannot be dragged.',
  'help.deleteFace.summary': 'Deletes the selected faces and extends the faces around them until they meet; often used to take out holes or fillets.',

  'help.deleteFace.body':
    'Click the faces to delete (several; click again to take one off) and press ✔: the faces around them extend to close the gap, so holes and fillets vanish.\n\n- While editing, the view shows the model before this feature; clicking a face adds or removes it.\n- Tick "Delete holes" to delete with them the faces that only they enclose (the bottom of a blind hole, for instance).\n- It is for imported models (which have no feature history), to take out holes and fillets; in a part of your own it is better to delete the feature that made them.',

  'help.deleteFace.keywords': 'delete face remove hole fillet imported direct edit',

  'help.deleteFace.see': 'move-face fillet import-step',
  'help.hole.summary': 'Drills holes at the points of a sketch: straight, counterbore, countersink, tapped or dowel pin; diameter and depth are set in the panel.',

  'help.hole.body':
    'First sketch on the face to be drilled, with "single points" (not the ends of lines or the centers of circles) where the holes go; select that sketch and press this command. A hole is drilled at every single point of the sketch, into the material.\n\n- Kind of hole: straight, counterbore, countersink, tapped (the drilled hole), dowel.\n- Standard size: pick a size and the diameters come from the table (a tapped hole is drilled to the tap size, the others to the clearance); pick "Custom" to type the diameter. Check the table values against your company standard.\n- A counterbore needs a counterbore diameter and depth; a countersink a countersink diameter and an angle (90° at first); the counterbore has to be bigger than the hole and shallower than it is deep, otherwise the feature fails with the reason.\n- Depth: a given depth or through all; the direction can be reversed.\n- For a blind hole, enable Drill point and enter the included angle (initially 118°). The given depth ends at the cylindrical shoulder, and the cone extends below it. With Drill point off, the hole has a flat bottom.\n- Dowel hole: give the nominal diameter, the tolerance grade (for example H7) and the entry chamfer; the hole is made at the nominal diameter, and the panel lists the limits of the hole and of the pin that goes with it.\n\nExample: an H7 dowel hole of Ø6 has the limits 6.000 to 6.012 mm (+0.012 / 0). When there is no material at the place of a point (the hole is outside the body, or the direction is wrong) the feature fails and says which point.\n\nYou can also select a plane and start Hole Wizard directly: place points in the sketch, then confirm to continue with hole settings. Cancel removes both the new sketch and hole; after confirmation one undo removes both. Standard tapped holes can include cosmetic threads sharing the hole specification and tolerance. Thread depth is either the full bore wall or an explicit depth within that wall. This creates annotation lines, not real thread geometry.',

  'help.hole.keywords': 'hole wizard counterbore countersink tapped dowel drill tolerance H7',

  'help.hole.see': 'sketch extrude-cut concept.property-manager',
  'help.screwBoss.summary': 'Grows screw bosses with a hole at the points of a sketch, with draft and ribs as options.',

  'help.screwBoss.body':
    'Makes a screw boss at every free point of the sketch, growing from the face the sketch is on (for example the inside floor of a shell) along its normal; the hole goes down from the top.\n\n- Outside diameter, hole diameter (the pilot hole, the diameter at the mouth; look up the screw\'s specification for a self-tapping screw), height, hole depth (blank = to the bottom).\n- Draft of the outside wall (narrowing to the top, blank = none); the hole can have its own draft (narrowing to the bottom, so that the core pin can be drawn out); "Same as outside" sets the two alike.\n- Ribs (gussets): triangular pieces at the foot; set the number, the rib thickness, how far out, the rib height and the start angle (0° is the x of the sketch), spread evenly; "Remove ribs" takes them away.\n- The boss sinks a little into the body, so it always joins; when it does not reach the body the feature fails. When the floor thickness of the shell is changed the bosses follow.',

  'help.screwBoss.keywords': 'screw boss pilot hole rib draft plastic',

  'help.screwBoss.see': 'shell draft snap-hook',
  'help.baseFlange.summary': 'Makes the base of a sheet metal part from a sketch: a closed outline is a flat plate, an open polyline a bent one.',

  'help.baseFlange.body':
    'The first feature of a sheet metal part: select a sketch and press this command. It also holds the sheet metal settings of the whole part.\n\n- A closed profile is a flat plate; an open polyline is a bent plate (a U, for example), the corners rounded automatically.\n- Thickness, bend radius (inside), K factor (how far from the inside the layer that keeps its length lies, 0 to 1, 0.5 at first).\n- Width (open profile): the width of the bent plate (50 at first). "Thickness to the other side" turns the way the thickness grows: the polyline of a bent plate is the outside face at first, and the inside face once it is turned.\n- The flat length of a bend is the straight part + the bend allowance; the bend allowance = the angle (in radians) × (inside radius + K × thickness).\n\nVerified examples (thickness 1.5, bend radius 2): a closed profile of 60 × 40 is a plate of 60 × 40 × 1.5 = 3600 mm³; a U channel (60 outside wide, 20 outside high, 40 long) is 5678.3 mm³, the panel says a flat length of 94.639, and K = 0.4 gives 94.168.',

  'help.baseFlange.keywords': 'sheet metal base flange thickness bend radius k factor flat length bend allowance',

  'help.baseFlange.see': 'edge-flange hem flat-pattern sketch',

  'help.jog.summary': 'Jogs the sheet along a sketch line: one side stays put while the other steps up or down, with two opposite bends and a flat web between them.',

  'help.jog.body':
    'Draw a sketch line on a face of the sheet as the jog line and press ✔; one side of the line stays fixed and the other is stepped up or down along the normal.\n\n- The "jog height" is the vertical offset between the two parallel plates; the "jog angle" is 90° at first, from 30° to 90°.\n- The height has a floor of (2 × inside bend radius + thickness) × (1 − cos angle): below it the two bends would cut through each other, and the feature fails and says so.\n- The inside bend radius and the K factor fall back to the sheet parameters when left unset.\n- Unlike a mid bend (one bend, the end plate turns by an angle), a jog bends twice: the end plate stays parallel but sits a step lower (or higher).',

  'help.jog.keywords': 'jog z bend sheet metal step height angle',

  'help.jog.see': 'edge-flange base-flange concept.selection',
  'help.edgeFlange.summary': 'Folds a flange up from an edge of a sheet metal plate, with length, angle and bend radius.',

  'help.edgeFlange.body':
    'Grows a bend and a flat flange on a straight edge of a sheet metal plate, as wide as the whole edge.\n\n- Click an edge of the plate in the view (clicking a face does nothing). The flange folds to the side of the face the edge you clicked belongs to; "Flip to the other side" changes it.\n- Flange length, measured from the outside virtual sharp at first (the outside size on a drawing); it can also be measured from the inside virtual sharp or after the bend.\n- Bend angle (blank = 90°) and bend radius (blank = that of the base).\n- Position: "Material inside" (the outside is flush with the edge and the plate is cut away near the edge) or "Bend outside" (the bend starts at the edge, the plate does not move).\n- The start and the end can be shortened, with a rectangular relief cut at the shortened end, so that flanges on neighboring edges do not touch at the corner.\n- Mitre: this flange and the one made before it next to the corner meet on a vertical plane at 45°; "Mitre at the start / end" takes the gap between the two flanges (0 = touching). Only for two 90° flanges with the same radius, material inside, bent the same way, on edges at right angles; the neighbour has to be made first and has to reach the corner. In the flat pattern the end at the corner follows the bend as a curve.\n\nVerified example: a plate 100 × 50 × 1.5 (7500 mm³), bend radius 2, 90°, length 30 from the outside, material inside: the plate loses 262.5, the bend is 323.98 and the flat is 1987.5, in all 9548.98 mm³.',

  'help.edgeFlange.keywords': 'sheet metal edge flange bend length angle relief inset',

  'help.edgeFlange.see': 'base-flange hem flat-pattern concept.property-manager',

  'help.breakCorner.summary': 'Chamfer or fillet external corners at sheet metal flange free ends, including the flat pattern.',
  'help.breakCorner.body': 'Select the external corner edge at an edge-flange free end, then set chamfer or fillet and its size. Supports open, non-mitred corners only. The cut is mapped to the flat pattern through the existing sheet-metal unfold flow.',
  'help.breakCorner.keywords': 'sheet metal break corner flange chamfer fillet flat pattern',
  'help.breakCorner.see': 'edge-flange hem flat-pattern',

  'help.midBend.summary': 'Bend a plate in the middle along a sketched line: one side stays, the other folds.',

  'help.midBend.body':
    'On a plate made by a base flange (closed profile), pick a sketch with one straight line, press "Mid Bend", and set the angle and the radius.\n\n- The left of the way the line is drawn stays, the right folds; "Keep the right of the line fixed" swaps the sides, "Fold against the sketch normal" the way it folds.\n- The zone of the bend is centred on the line and as wide as the bend allowance, so the flat pattern is the plate as drawn (the flat view has one more bend line).\n- There can be no hole or notch in the zone: the plate there has to be a plain strip; it says why when it is not.\n- Sequential bends can be mixed with ordinary flanges, hems and jogs; each bend requires one planar strip clear of existing curved bends.\n- The sketch has to be parallel to the plate; when the side that folds runs into the other it says so.',

  'help.midBend.keywords': 'sheet metal mid bend sketched bend bend line plate',

  'help.midBend.see': 'base-flange edge-flange flat-pattern',
  'help.hem.summary': 'Folds the edge of a sheet metal plate back on itself (a 180° bend).',

  'help.hem.body':
    'Makes a 180° bend on a straight edge of a sheet metal plate, a part of the plate folded back over the plate.\n\n- Click an edge of the plate in the view; "Return length (after the bend)" is the length of the flat that is folded back.\n- "Gap between the two layers (inside)" is the distance between the inside faces of the two layers, and the inside radius of the bend is half of it; a closed hem is a small gap (the gap cannot be 0: a bend with no inside has no shape).\n- Position: "Material inside" (the outside is flush with the edge) or "Bend outside".\n- Shortening the start and the end and the reliefs work as for an edge flange; a hem can also go on the end of a flange as a returned lip.\n\nVerified example: a plate 100 × 50 × 1.5, a gap of 1 (inside bend radius 0.5), a return of 10, material inside: 8394.52 mm³ (the plate loses 150, the bend is 294.52, the flat 750); with the bend outside: 8544.52 mm³.',

  'help.hem.keywords': 'sheet metal hem fold back 180 gap closed lip',

  'help.hem.see': 'edge-flange base-flange flat-pattern',
  'help.flatPattern.summary': 'Works out the flat pattern (the unfolded plate), bend lines and a bend table of a sheet metal part, and writes it as DXF.',

  'help.flatPattern.body':
    'Works out the flat pattern (the unfolded sheet) of a sheet metal part and draws the outline and the bend lines (red dashed) in a window. The part needs a base flange, otherwise it says "This part is not sheet metal".\n\n- The window lists the overall size, the area, the thickness, the volume and the bend table (angle, inside radius, direction "up / down", bend allowance, position).\n- "Export DXF" writes the outline and the bend lines to a DXF file.\n- The flat pattern is worked out from the bend data (the solid is not unfolded); the window follows when the model changes; nothing is saved in the file.\n- An edge flange or hem on a flange of a bent base flange cannot be unfolded yet; it says why.\n\nVerified example (plate 100 × 50 × 1.5, radius 2, K 0.5): add a flange of 90°, length 30 from the outside, material inside, and the flat length is 100 − 2 × (2 + 1.5) + 30 + 4.3197 = 127.3197, the width 50, the area 6365.98, one bend of 90° up; K = 0.4 gives 127.0841; the volume unfolded is that of the folded part (K = 0.5).',

  'help.flatPattern.keywords': 'sheet metal flat pattern unfold bend line bend table dxf allowance',

  'help.flatPattern.see': 'base-flange edge-flange hem',
  'help.snapHook.summary': 'Makes a snap hook on a plastic part: a cantilever beam with a wedge-shaped hook.',

  'help.snapHook.body':
    'Makes a cantilever beam at every free point of the sketch, growing from the face the sketch is on along its normal; the end of the beam has a wedge-shaped hook sticking out along the angle: flat underneath (the face that catches), sloped on top (the lead-in).\n\n- Width, beam thickness (along the angle), beam length, hook height, hook depth (how far it sticks out).\n- The beam sinks a little into the body, so it always joins.\n- The sizes are typed by hand; the program does not work out the strain of the beam or choose the material and the angle for you.\n- Tick "Window under the hook" to cut a window under the hook as well, in front of the beam (for the core to pass from below, so that the catch face of the hook is no longer an undercut): from the front of the beam to the tip of the hook and the "clearance" beyond it, the clearance beyond each side too, the depth counted into the body from the sketch plane, more than the thickness of the floor to go through.\n- Cut the other half with "Snap catch" (a window).',

  'help.snapHook.keywords': 'snap hook cantilever beam latch plastic',

  'help.snapHook.see': 'snap-catch vent screw-boss',
  'help.snapCatch.summary': 'Makes the rectangular window a snap hook catches on in a plastic part.',

  'help.snapCatch.body':
    'Cuts a rectangular window at every free point of the sketch, for the hook of a snap hook to catch in.\n\n- It cuts the "cut depth" into the body from the face the sketch is on; the depth has to be more than the wall to go through.\n- The sizes are typed by hand: the width of the hook and how far it sticks out, plus the clearance the process needs.\n- In the opening direction of the shell the undercut analysis finds this window (it is an undercut), so the mold needs a slider or a hand-loaded core.',

  'help.snapCatch.keywords': 'snap catch window latch undercut',

  'help.snapCatch.see': 'snap-hook vent undercut-analysis',
  'help.vent.summary': 'Makes a row of vent slots in a face of a plastic part.',

  'help.vent.body':
    'Cuts a row of slots at every free point of the sketch, for the vents of a housing.\n\n- The number of slots, the pitch (center to center), the size of the slots and the angle; the row is centered on the point and the long side of a slot runs along the angle; the slots can have round ends.\n- It cuts the "cut depth" into the body from the face the sketch is on; the depth has to be more than the wall to go through, but it also cuts into the walls behind, so do not go much beyond.',

  'help.vent.keywords': 'vent slots ventilation housing cut',

  'help.vent.see': 'snap-catch shell sketch',
  'help.draft.summary': 'Tilts the selected faces by a draft angle about a neutral face.',
  'help.draft.body':
    'Click the neutral face first, then the faces to draft, type the draft angle and press ✔. Away from the neutral face the walls narrow by default; with "Reverse draft direction" they widen the farther they are from it.\n\nChecked example: a 20 × 10 × 10 block with the top face as the neutral face and its four sides drafted 3° is about 1846.44 mm³; reversed, about 2160.89 mm³. Three of the sides can only be picked after turning the view.',
  'help.draft.keywords': 'draft pull neutral face angle',
  'help.shell.summary': 'Hollows the solid out to a thin wall, with the faces you pick as openings.',
  'help.shell.body':
    'Click the faces to remove, type the wall thickness and press ✔ (while editing, the view is the model before the shell; press ✔ to see the result).\n\n- Walls go inward by default; check "Shell outward" to go outward.\n- "Faces with a different thickness" gives single flat walls their own thickness.\n- A wall thicker than the shape allows (for example more than half the side of a block) makes the feature fail with "The wall is thicker than this shape allows…"; make it smaller and it recovers.\n\nChecked example: a 40 × 30 × 10 block with its top face open and a wall of 2 inward is 4512 mm³; outward, 5952 mm³.',
  'help.shell.keywords': 'shell hollow wall thickness opening outward',
  'help.moveFace.summary': 'Pushes the selected flat face by a distance and extends the faces around it, to edit an imported model directly.',

  'help.moveFace.body':
    'Select the planar end face, click Target plane, then select a datum in the tree or a parallel planar model face in the graphics area. The target dropdown also selects datum planes. Confirm to extend or shorten automatically, preserving conical taper without calculating distance or radius. Target edits regenerate the feature. Targets must precede this feature; crossing the cone apex is rejected. Tangent fillets must be handled first. Choose Distance to return to distance mode.',

  'help.moveFace.keywords': 'move face direct edit imported distance',

  'help.moveFace.see': 'delete-face fillet import-step',
  'help.offsetSurface.summary': 'Offsets the selected faces by a distance into a surface body.',

  'help.offsetSurface.body':
    'Click the faces to offset (all the faces of a region offsets that region), type the "offset distance" and press ✔: a new surface body is made and the original body stays.\n\n- A positive value goes to the outside of the face, a negative one to the inside, and 0 sews and deep-copies the selected faces in place as a surface body (copy surface).\n- Corner join: arc (every point is the same distance from its source) or sharp (a meeting of the faces).\n- The result is measured after the offset; when it differs from the distance asked by more than the tolerance (0.05 mm) the feature fails and says by how much.\n- A surface body is not a part: it has no mass, is not in the parts list, takes no part in interference or drawings, and goes into STEP as a shell.\n- While editing, the result of the offset is shown.',

  'help.offsetSurface.keywords': 'offset surface surface body distance',

  'help.offsetSurface.see': 'thicken knit split-line',
  'help.splitLine.summary': 'Projects the closed outer loop of a sketch onto a face and splits the face into regions.',

  'help.splitLine.body':
    'First sketch a closed outline, then press this command: choose the "sketch to project" and the "face to split"; the outline is projected along the sketch normal onto the face and the face is cut into regions.\n\n- The faces of the regions have names of their own (`<feature>:side:<sketch>.<loop>`) which do not change when the sketch does, and can be picked for an offset surface.\n- When the direction is wrong tick "Reverse projection direction"; "Through all" splits every layer of faces the view passes through.\n- The edges of the outline must not lie along the seam of a cylinder or cone, otherwise it fails.\n- A projection that does not reach the face, a face that is gone, and a sketch that is not closed are each explained.',

  'help.splitLine.keywords': 'split line project region face sketch',

  'help.splitLine.see': 'offset-surface trim-surface sketch',
  'help.knit.summary': 'Sews surfaces together into one surface body or a solid.',

  'help.knit.body':
    'Sews several surface bodies into one: tick the bodies in the list, or click faces of bodies in the view.\n\n- Knit tolerance: edges closer than this are sewn together; blank means 0.01 mm.\n- When the sewn result is closed, tick "Make a solid when closed" to get a solid; free edges left after sewing mean it is not closed, and the result is still a surface.\n- The result is the first body picked, the others are used up; the names of the faces stay.\n- When there is no surface body to pick, first make an offset, fill or flat surface.',

  'help.knit.keywords': 'knit sew surface body solid tolerance',

  'help.knit.see': 'offset-surface thicken fill-surface',
  'help.fillSurface.summary': 'Patches a surface across a loop of edges.',

  'help.fillSurface.body':
    'Click the edges that enclose a boundary and a surface is made across it, a new surface body.\n\n- Continuity with the neighboring faces: set a patch-wide default (tangent or contact) or override continuity per edge; tangent requires a single neighboring face on that edge.\n- How far the fill lies from the edges at most, and how many degrees the tangents differ, are shown under the panel; beyond the tolerance it fails.\n- Often used to close holes or corner blends, then knit into a solid.',

  'help.fillSurface.keywords': 'fill surface patch hole tangent continuity',

  'help.fillSurface.see': 'knit flat-surface offset-surface',
  'help.flatSurface.summary': 'Patches a flat surface across a closed loop of edges.',

  'help.flatSurface.body':
    'Select a closed loop of edges lying in one plane, or select a closed sketch directly, to create a planar face as a new surface body.\n\n- Edge loop mode: the edges must form a closed loop in one plane; otherwise the feature fails and says why.\n- Sketch mode: builds planar surface(s) directly from the closed regions of the sketch (including inner holes) without extend/trim workarounds.\n- The result can be knitted with other surfaces into a solid.',

  'help.flatSurface.keywords': 'flat surface planar cap close',

  'help.flatSurface.see': 'fill-surface knit',
  'help.trimSurface.summary': 'Cuts regions in a surface with a sketch and keeps one side.',

  'help.trimSurface.body':
    'The closed outline of a sketch is projected along the sketch normal onto the faces of a surface body, which cuts them apart; the inside (or the outside) of the outline is kept and the rest dropped.\n\n- Choose the sketch and the surface body, and for "Keep" the inside or the outside of the outline.\n- When the direction is wrong choose "Reverse".\n- The edges of the outline must not lie along the seam of a cylinder or cone.\n- Only the outer loop of the outline is used; holes inside the sketch are not handled.',

  'help.trimSurface.keywords': 'trim surface keep inside outside outline project',

  'help.trimSurface.see': 'split-line extend-surface knit',

  'help.mutualTrim.summary': 'Cut two surfaces where they cross, then pick which pieces stay.',

  'help.mutualTrim.body':
    'Select two surface bodies: they are cut where they cross, and each body becomes its pieces.\n\n- A piece is named after the face it came from; when one face falls into several they get #1, #2… (in the order of their position).\n- Pick a piece in the graphics area to take it away, pick again to take it back; or take it back from the list "Pieces taken away" in the panel.\n- At least one piece of each body has to stay.\n- When the surfaces have no curve in common (they do not meet or only touch), or lie on each other in part, it says so.\n- The two bodies can go on into "Knit" and "Thicken".\n- The order of the pieces of one face is by position: when a dimension changes and the number of pieces with it, a piece picked before may not be found, and it says so.',

  'help.mutualTrim.keywords': 'mutual trim trim surface crossing cut keep pieces',

  'help.mutualTrim.see': 'trim-surface knit thicken',
  'help.extendSurface.summary': 'Extends the edges of a surface body by a distance.',

  'help.extendSurface.body':
    'Select an edge of a surface body and type the "extend distance": the face grows on in its own direction.\n\n- Only a surface body of a single face can be extended.\n- The edge you pick decides which side extends; an edge that goes all the way round (with no ends) cannot be extended.\n- Use it before "Cut with surface" to make the surface go right through the solid.',

  'help.extendSurface.keywords': 'extend surface distance edge',

  'help.extendSurface.see': 'cut-with-surface trim-surface offset-surface',
  'help.thicken.summary': 'Gives a surface body a thickness and makes it a solid.',

  'help.thicken.body':
    'Select a surface body, type the "thickness" and press ✔: the surface is thickened into a solid.\n\n- A positive value goes to the side of the surface normal, a negative one to the other side.\n- Tick "Both sides": the thickness is the total, half each side of the surface (a negative value is the same as a positive one).\n- Tick "Keep the surface": the surface body is left as it is, and the result is another, new solid body; the faces of the solid have "copy" in their names, so that no two bodies have a face of the same name.\n- The result replaces the surface body and becomes a solid (the surface is used up) when the surface is not kept.\n- It measures afterward whether the farthest point is this far from the surface, and fails when it is far off.',

  'help.thicken.keywords': 'thicken surface solid thickness',

  'help.thicken.see': 'knit offset-surface cut-with-surface',
  'help.cutWithSurface.summary': 'Uses a surface as a knife to cut one side away from a solid.',

  'help.cutWithSurface.body':
    'Divides a solid with a surface body: choose the solid and surface body, then set a plane normal or fixed XYZ vector as the direction.\n\n- Choose whether to keep the side behind or ahead of the direction; the surface body stays as it is.\n- The surface has to go right through the solid; when it is too small use "Extend surface" first.\n- "Reverse direction" reverses the direction vector.\n- Vector components must be finite and the vector cannot be zero. Clicking faces of either body also picks them.',

  'help.cutWithSurface.keywords': 'cut with surface split solid remove side',

  'help.cutWithSurface.see': 'extend-surface thicken extrude-cut',
  'help.lipGroove.summary': 'Makes a lip or a groove along the outline in a face of a plastic part, so that two halves fit together.',

  'help.lipGroove.body':
    'Makes a ring along the outer outline of a face (usually the rim of a shell), as a lip or a groove, for a lid to fit.\n\n- Which face it goes on: click a planar face.\n- Kind: a lip (grows out from the face by the "height") or a groove (cut into the body by the "depth").\n- Offset from the edge and the width of the ring: the outline is offset inward by "offset" and by "offset + width", and the ring lies between the two lines.\n- The ring has to lie wholly on the face and not cover a hole in it, so the rim of the shell has to be wide enough; otherwise the feature fails and says why.\n- The groove in the lid is the same feature, with the width and depth enlarged by the clearance of the fit.',

  'help.lipGroove.keywords': 'lip groove lid fit shell rim',

  'help.lipGroove.see': 'shell draft snap-hook',
  'help.combine.summary': 'Adds bodies, subtracts them (the main body minus the tool bodies) or keeps what they share.',

  'help.combine.body':
    'Combines several bodies into one: choose the "main body" and the "bodies to combine", then the kind.\n\n- Add: bodies that touch are merged into one.\n- Subtract: the main body less the other bodies (the tools).\n- Common: only the part where the bodies overlap (the intersection) is kept.\n- The result is the main body and the others are used up. Click the faces of bodies in the view to add or remove them; adding needs the bodies to touch, subtracting and common take the main body\'s relation to them.',

  'help.combine.keywords': 'combine bodies add subtract common intersect boolean',

  'help.combine.see': 'mirror extrude concept.property-manager',
  'help.linearPattern.summary': 'Repeats the selected features along one or two directions.',

  'help.linearPattern.body':
    'Copies the selected features along one or two directions.\n\n- Features to pattern: tick one feature, or several one after the other (sketches and datums may lie between); what is patterned is the material they add to and take from the body.\n- Direction 1: a straight edge, a datum axis or a plane (its normal); give the spacing and the number of instances (the original counts as one); "Reverse direction" goes the other way.\n- "Add direction 2 (a grid)" adds another direction, making a grid of rows × columns.\n- Instances to skip: press an instance to leave it out, press again to bring it back; number 0 is the original, in a grid they are "row × column".\n\nExample: one hole patterned 3 times at 15 mm puts the holes at 0, 15 and 30 mm; a 3 × 2 grid is 6 holes, 5 with one skipped.',

  'help.linearPattern.keywords': 'linear pattern array spacing instances grid skip copy',

  'help.linearPattern.see': 'circular-pattern mirror hole concept.property-manager',
  'help.circularPattern.summary': 'Repeats the selected features around an axis.',

  'help.circularPattern.body':
    'Copies the selected features round an axis.\n\n- Features to pattern: tick one feature, or several one after the other.\n- Axis: a straight edge, a datum axis, a cylindrical or conical face (its axis).\n- The angle and the number of instances (the original counts as one); with "Equal spacing (the angle is shared by the instances)" the angle is the total, shared by all the instances. "Reverse direction" turns the other way.\n- Instances to skip: press one to leave it out, press again to bring it back.\n\nExample: one hole patterned 6 times about the center axis, equal spacing, 360°, puts a hole every 60°; 4 times at 360° is every 90°.',

  'help.circularPattern.keywords': 'circular pattern array round axis angle instances',

  'help.circularPattern.see': 'linear-pattern curve-pattern mirror hole concept.property-manager',
  'help.curvePattern.summary': 'Repeats the selected features along a 3D edge or sketch curve.',

  'help.curvePattern.body':
    'Copies the selected features along a 3D model edge or sketch curve.\n\n- Features to pattern: tick one feature, or several one after the other.\n- Curve path: a 3D model edge (line, arc, spline) or a sketch outline.\n- Spacing mode: "Equal spacing" shares the curve length equally among instances; uncheck to specify the instance step distance.\n- Alignment: "Tangent to Curve" rotates instances to follow the curve tangent; "Keep Seed Orientation" maintains the seed\'s original orientation and translates only.\n- "Reverse direction" patterns along the opposite curve direction.\n- Instances to skip: click an instance number to skip it, click again to restore.\n\nExample: 6 mounting holes equally spaced and tangent-aligned along the circular top edge of a cylinder.',

  'help.curvePattern.keywords': 'curve pattern curve-driven edge array spline tangent alignment instances spacing',

  'help.curvePattern.see': 'linear-pattern circular-pattern mirror hole concept.property-manager',
  'help.mirror.summary': 'Mirrors the selected features or bodies about a plane.',

  'help.mirror.body':
    'Mirrors features, or a whole body, to the other side of a plane.\n\n- What to mirror: "Features" (the material they add to and take from the body) or "Bodies" (an image of the whole body).\n- Mirror plane: a datum plane or a planar face of the model.\n- "Merge result": the mirrored body joins the bodies it touches (the original too); without it the mirror is a new body.\n\nExample: a 10 × 10 × 10 block lying against the mirror plane (x = 0), its body mirrored in the right plane and merged: one solid of 20 × 10 × 10, 2000 mm³.',

  'help.mirror.keywords': 'mirror symmetry plane body feature merge',

  'help.mirror.see': 'linear-pattern circular-pattern concept.property-manager',
  'help.refPlane.summary': 'Makes a reference plane (offset, angle, three points, parallel…).',

  'help.refPlane.body':
    'Makes a datum plane for reference: to sketch on, to mirror in, or to end an extrusion at.\n\n- Kinds: offset (a distance from a reference plane), angle (0° is parallel to the reference, 90° square to it), three points (click vertices or reference points), parallel (through a point, parallel to a reference), perpendicular (through a point, square to a straight edge or datum axis), midplane (midway between two parallel faces), tangent (tangent to a cylinder and parallel to a reference; "Reverse direction" goes to the other side of the cylinder), normal to curve (through a vertex or reference point on an edge — a helix too, usually its end — square to the edge there; the place to draw the profile of a sweep, a spring for one; a point off the curve is refused).\n- The reference can be a planar face in the view, or one of the datum buttons in the panel (front, top, right).\n- The datum plane follows the model: when the face it refers to changes, the plane moves with it.',

  'help.refPlane.keywords': 'datum plane reference geometry offset angle midplane tangent normal to curve sweep profile',

  'help.refPlane.see': 'ref-axis ref-point coord-sys',
  'help.refAxis.summary': 'Makes a reference axis.',

  'help.refAxis.body':
    'Makes a datum axis, to turn about, to pattern along, or as the axis of a circular pattern.\n\n- Kinds: straight edge (the axis runs along the edge you select), two points (through two vertices or reference points, directed from the first to the second), cylindrical or conical face (the axis of the face), two planes (the line where two planes meet).\n- Two parallel planes have no line of meeting; the feature fails and says so.\n- The axis follows the elements it refers to.',

  'help.refAxis.keywords': 'datum axis edge two points cylinder planes reference geometry',

  'help.refAxis.see': 'ref-plane ref-point circular-pattern',
  'help.refPoint.summary': 'Makes a reference point.',

  'help.refPoint.body':
    'Makes a reference point, for the points of a three-point datum plane, the ends of a datum axis, or places to measure.\n\n- Kinds: coordinates (X, Y, Z from the part origin, expressions allowed), center (the center of a circular edge, the midpoint of a straight edge, the center of a sphere, the center of any other face), axis and plane (where a datum axis or a straight edge passes through a plane).\n- An axis parallel to the plane has no point of crossing; the feature fails and says so.',

  'help.refPoint.keywords': 'reference point coordinates center midpoint intersection',

  'help.refPoint.see': 'ref-plane ref-axis coord-sys',
  'help.coordSys.summary': 'Makes a coordinate system, which can place the part when exporting STEP.',

  'help.coordSys.body':
    'Makes a coordinate system, which can be chosen as the origin and the directions when exporting STEP.\n\n- Origin: pick a vertex or reference point; without one it is the part origin.\n- The X axis runs along the direction you select (a straight edge, a datum axis or the normal of a plane); Y is the part of the selected direction square to X; Z = X × Y (always right-handed).\n- "Flip X axis" and "Flip Y axis" change the directions.\n- When X and Y are parallel Z cannot be decided; the feature fails and says so.',

  'help.coordSys.keywords': 'coordinate system origin step export direction right-handed',

  'help.coordSys.see': 'ref-plane export-step ref-point',
  'help.importStep.summary': 'Reads a STEP or IGES file as the body of the part, repairing it only when needed; an STL file comes in as a reference mesh.',

  'help.importStep.body':
    'Reads a STEP or IGES file in as a body of the part, repairing it when necessary.\n\n- Press it in a new part, choose the .step or .igs file in the browser\'s window, wait a few seconds; the model appears in the 3D window and the tree gains a row "Import1".\n- Double-click "Import1" (a single click only selects) to open its panel: "Imported data" (the file name; the data is kept in the part file, so the original is not needed) and "Diagnostic report" (how many solids and faces the file holds, the result of the validity check, what was changed).\n- The "sewing tolerance" (0.01 at first) matters only when the file holds surfaces and no solid; most IGES files are such files, and their surfaces are sewn into a solid.\n- "Open" also opens a STEP or IGES file, as a new part holding it.\n- You can then add features to it: sketch on its faces, extrude, delete faces, move faces and so on.\n- When the diagnostic report has warnings, look again with "Check geometry".\n- An STL file (binary or ASCII) does not become a body but "Mesh1" in the tree: a reference triangle mesh you can view and compare against; features, mass, the parts list and exports do not use it. STL records no unit, so before it is read you are asked the unit of the file (mm or inch), with the size either way; you can change it later in the mesh\'s panel. The panel lists the triangles, the extent, the surface area, and whether it is closed (only then does it have a volume); holes, inconsistent orientation and non-manifold edges are listed as warnings.\n\nVerified example: a plate of 40 × 30 × 10 with a hole of radius 4 in the middle: volume 40 × 30 × 10 − π × 4² × 10 ≈ 11497 mm³.\n- "Recognize Features": right-click "Import1" in the tree, or press the button at the bottom of its panel; it replaces the imported body by sketches, extrusions, revolves, holes (straight, counterbore, countersink), fillets and chamfers of this program (a corner where three chamfers meet included). Blends stacked on each other, such as a fillet that ends on a chamfer, are refused for now. A wall drafted from a spline outline (as the draft of Extrude makes one) is read as one drafted extrusion with that draft, its spline the drawn curve, and rounds along such a wall are read too. The result is rebuilt and compared with the original (volume, area and the volume not shared); it is applied only when it is the same solid (relative error ≤ 1e-6), as one step to undo. If any face cannot be explained (a freeform face, for example) nothing changes and the reason is given. If a freeform face is really the straight wall of an extruded spline outline, tick "Approximate spline outlines with biarcs" in the panel (off by default): the outline is made of arcs, close to the original but not the same. The maximum error (within 0.01 mm) and the measured distance are shown when it finishes, and what is compared is the area of the sections and the area they do not share. A spline wall with draft is not supported, and one sketch holds about 120 arcs as measured, so an outline with many bends is refused. While it runs, Cancel in the status bar stops it; it also stops by itself past its time or memory limit, and the model is not changed either way. Every feature can then be edited as usual, and its sketches are fully defined (lengths, positions and radii are dimensions). Separate regions at the same height can become separate extrusions with their own draft angles. Each connected region must have a uniform draft.',

  'help.importStep.keywords': 'import step iges igs stl mesh body diagnostic report repair sewing unit recognize features feature recognition rebuild FeatureWorks',

  'help.importStep.see': 'delete-face move-face check-part export-step export-iges',

  'help.cosmeticThread.summary': 'Draws a cosmetic thread on the selected cylinder or hole wall: display only, no real thread geometry.',

  'help.cosmeticThread.body':
    'Pick a cylindrical face (an external thread) or the wall of a hole (an internal thread) in the graphics area, choose a standard designation (M8, 1/4-20 UNC, …) or custom major, minor and pitch values, pick the end condition (through, or a given depth) and press ✔.\n\n- The 3D window draws a 3/4 thin arc at the end face, Drawings follow ISO 6410-1: a 3/4 thin arc seen end on, two thin lines seen from the side or in section. A view with hidden lines removed or shaded leaves out a thread that cannot be seen (a tapped hole not cut open, for one); showing hidden lines draws the part that cannot be seen dashed (its thread limit too) and the part that can be seen thin; wireframe draws all of it thin.\n- The geometry of the part does not change: no thread kernel and no booleans, so volume and mass are unaffected.\n- Only cylindrical faces are accepted; a plane, a cone or a free surface makes the feature fail and say why.\n- The depth (the given length) must be greater than 0.',

  'help.cosmeticThread.keywords': 'cosmetic thread representation ISO 6410 external internal cylinder',

  'help.cosmeticThread.see': 'thread hole export-step',

  'help.split.summary': 'Cuts bodies in two with a datum plane or a planar face of a solid.',

  'help.split.body':
    'Pick a datum plane or a flat face of a solid as the cutting plane and press ✔; every body it crosses is cut into two independent solids, both kept in the part.\n\n- With a datum plane the cut runs along that plane; with a face of a solid it runs along the infinite plane of that face (enlarged automatically so that it cuts through).\n- By default every body that crosses the tool is cut.\n- When the plane crosses no body at all, the feature fails and says so.\n- The resulting solids can be selected, suppressed or deleted one by one; faces keep their persistent names.',

  'help.split.keywords': 'split body cut plane datum plane',

  'help.split.see': 'concept.selection move-face import-step',

  'help.moveCopyBody.summary': 'Translate or rotate one or more solid bodies, optionally copying them.',

  'help.moveCopyBody.body':
    'Select the solid bodies to move or copy, enter translation offsets along X, Y, Z, or choose a rotation axis and specify the rotation angle.\n\n- Rotation axis: choose principal axes (X/Y/Z) or pick datum axes, straight edges, cylindrical faces, or datum planes.\n- Check "Copy Body" to keep the original body and generate new independent bodies; leave unchecked to move the original in-place.\n- Preserves exact topological element order and shape with rigid transformation; volume is strictly conserved.\n- Useful for multi-body configurations, positioning duplicate components, or creating aligned assemblies of bodies.',

  'help.moveCopyBody.keywords': 'move copy body translate rotate rigid transform multi-body',

  'help.moveCopyBody.see': 'split combine import-step',

  // ---------------------------------------------------------------- assembly
  'help.insertComponent.summary': 'Inserts a part file into the assembly as a component.',

  'help.insertComponent.body':
    'Adds a part file (.3dbx) or another assembly (.3dba, which becomes a sub-assembly) to the assembly as a component.\n\n- Click one in the "Parts to insert" list, wait for it to load, and click an empty place in the 3D window to put it there; ✔ on the panel puts it at the origin.\n- The same part can be inserted many times; the names in the tree carry numbers: dowel<1>, dowel<2>.\n- A sub-assembly is rigid: its own mates do not change because of what is done outside, and the parts inside cannot be moved one by one here; open the sub-assembly to change them.\n- "Standard parts library": choose the kind (socket head screw ISO 4762, cup point set screw ISO 4029, dowel pin ISO 8734, plain washer ISO 7089), the size and the length and add it; they are part files made with variables, and have no thread.',

  'help.insertComponent.keywords': 'insert component part sub-assembly standard library screw dowel washer',

  'help.insertComponent.see': 'new-assembly mate move-component',
  'help.mate.summary': 'Fixes the position of components relative to each other with mates (coincident, parallel, perpendicular, concentric, distance…).',

  'help.mate.body':
    'A mate says how faces, edges or vertices of two components lie against each other, which positions the parts.\n\n- Click, in the 3D window, elements on two different components (for example the cylinder of a pin, then the inside wall of a hole in the plate); datum planes and the origin are picked from the small tree in the top left corner of the view. With a sub-assembly you can click a face of a part inside it directly.\n- "Standard mates": coincident, parallel, perpendicular, tangent, concentric, lock, distance, angle. The program suggests one for the elements you picked (lit); the ones that cannot be used are grayed.\n- "Mate alignment" (aligned / anti-aligned) can be changed; distance and angle need a value, and can have a minimum and maximum limit.\n- "Advanced mates": width (two width faces and two tab faces), symmetric (two elements of one kind and a plane of symmetry).\n- When the panel says the mate holds, press ✔ to add it; when it says it contradicts the earlier mates and the assembly would be over-defined, do not add it.\n- The tree has a "Mates" folder with a row for each, showing its state.\n- In the tree, (f) before a name is fixed and (-) can move; the first component is fixed automatically.',

  'help.mate.keywords': 'mate coincident parallel perpendicular tangent concentric lock distance angle width symmetric position',

  'help.mate.see': 'move-component fix-component insert-component',
  'help.moveComponent.summary': 'Moves a component by dragging or by typing values.',

  'help.moveComponent.body':
    'Moves a component by dragging or by typing numbers; it also rotates (see "Rotate component").\n\n- Hold the left button on a component in the 3D window and drag; the component moves only along the freedoms its mates leave. Esc cancels the drag.\n- "By Delta XYZ": moves by ΔX, ΔY, ΔZ; "To XYZ position": moves the origin of the component to that position (assembly coordinates); press "Apply" or Enter after typing. Each move is one undo step.\n- "Collision detection (stop before contact)": when ticked, a component dragged against another stops before touching it and what it hit shows red; what already overlapped before the drag does not count.\n- A component that is fixed, fully defined by mates or suppressed cannot be moved, and the panel says why; nor can anything move while the exploded view is open, press "Collapse" first. A part inside a sub-assembly cannot be moved by itself.',

  'help.moveComponent.keywords': 'move component drag delta position collision freedom',

  'help.moveComponent.see': 'rotate-component mate fix-component',
  'help.rotateComponent.summary': 'Rotates a component.',

  'help.rotateComponent.body':
    'Turns a component: by dragging, or by typing angles about the X, Y and Z axes of the assembly.\n\n- Choose "Rotate" on the panel, then dragging a component in the 3D window turns it; dragging with the right button always turns. The component turns only about the freedoms its mates leave.\n- You can also type angles (degrees) about the X, Y and Z axes of the assembly and press "Apply"; each is one undo step.\n- A component that is fixed, fully defined by mates or suppressed cannot be turned.',

  'help.rotateComponent.keywords': 'rotate component turn angle drag right button',

  'help.rotateComponent.see': 'move-component mate fix-component',
  'help.moveWithTriad.summary': 'Shows a triad on the selected component: drag an arrow, square or ring to move or turn it exactly.',
  'help.moveWithTriad.body':
    'Select a component (or right-click one), then press this command; the triad appears at the middle of the component, along the assembly\'s X (red), Y (green) and Z (blue). With Move Component open, the selected component shows it too.\n\n- **Arrow**: moves along that axis only, without turning.\n- **Square**: moves in that plane only, without turning or leaving the plane.\n- **Ring**: turns about that axis only; the middle stays.\n- A direction a mate locks does not move; where the mates allow only another motion (such as turning about another axis), the drag is not taken and the component stays. Collision detection still works.\n- Right-click a ring: turn 90°, −90° or 180° about it. Right-click any handle: Move to XYZ… opens Move Component on To XYZ position.\n- Steps: set the move (mm) and turn (°) steps under Triad steps in the Move Component panel; 0 does not snap; a negative, empty or non-number value is refused with the reason.\n- A fixed, fully defined or suppressed component cannot be used; the reason is given. Each drag is one undo step; Esc ends it.',
  'help.moveWithTriad.keywords': 'triad move turn rotate drag step snap',
  'help.moveWithTriad.see': 'move-component rotate-component mate',
  'help.motionStudy.summary': 'Motion study: takes a distance or angle mate, or a turn about an axis, from a start value to an end value, solving the mates and checking collisions frame by frame.',
  'help.motionStudy.body':
    'On the Assembly tab press "Motion Study", choose the driver, the start and the end, and press "Run".\n\n- **Driver**: a distance or angle mate (mm or °), or "Turn about an axis": pick in the view, in turn, the axis (a line, a circular edge, a cylinder or cone face), a reference direction on the component of the axis, and a direction on the turning part; a turn may go round several times.\n- **Start and end**: type them, or drag a part in the view to where you want it (the driving mate is let go for the drag, which is only a preview and is not written), then press "Set as start" or "Set as end" to read the value measured.\n- **Run**: the study is first kept in the document (one undo step), then solved frame by frame in the background with the distances between the components checked; "Stop" stops it. The result says how many frames, the least clearance and between which two; where the mates no longer hold, the mechanism goes over to another solution, or two components touch, it stops and says at which driver value. The two that touch are red on that frame. Copies made by patterns and mirrors are checked too: each follows its seed and the direction of the pattern in every frame, and only the copy that touches is red.\n- **Timeline**: the slider shows any frame, "Play" plays from start to end, and with "Back and forth" ticked it goes back and forth until "Pause"; playing only changes what is shown, not the document.\n- While the study is open, mates cannot be edited and components cannot be moved or deleted, and it is said why; any change to the assembly (an undo, for example) voids the results, and the study must be run again.\n- Limits: parts inside one sub-assembly are not compared with each other; parts that cannot be read are not checked (their number is shown); many copies take longer to run.\n- **Video**: after a run, choose the size (1280×720 or 1920×1080), 30 or 60 frames a second and the length one way (1 to 60 seconds) under the timeline, and press Export MP4. The video has the view and display of that moment; every frame is drawn for itself, so none is dropped. With back and forth it returns to the start. A study that stopped at a contact, or where it could not be assembled, is shown up to there. Cancel leaves no file; a browser that cannot encode H.264 says so. There is no sound and no camera movement.',
  'help.motionStudy.keywords': 'motion study motion animation simulation driver collision clearance timeline play back and forth turn',
  'help.motionStudy.see': 'mate interference clearance explode',
  'help.explode.summary': 'Makes an exploded view: moves components apart along directions; it only changes the display, not where they are assembled.',

  'help.formSubAssembly.summary': 'Makes the components you pick, and the mates among them, into a new sub-assembly file.',

  'help.formSubAssembly.body':
    'In the "Form sub-assembly" panel tick the components to put in (at least two), type the file name and press ✔.\n\n- The new .3dba file is written next to the assembly; it holds those components (at the poses the mates have put them at) and the mates only among them; when none of them is fixed, the first is fixed inside the sub-assembly.\n- In the assembly the components are replaced by one component that stands for the sub-assembly, at the origin, so no part moves; when one of them was fixed, it is fixed too.\n- A mate with an end outside now goes through the sub-assembly (by a path to the part inside), and the outside positioning stays. The steps of the exploded views name the sub-assembly in place of those components.\n- It cannot be formed when a pattern or mirror is made of these components (their copies are worked out in the assembly); it says which one; and when the file name is taken, pick another.\n- A sub-assembly is rigid: to change a part or a mate inside, open that sub-assembly. Forming is one undo step, but the file that was written is not deleted by undo.',

  'help.formSubAssembly.keywords': 'form sub-assembly subassembly assembly components group',

  'help.formSubAssembly.see': 'insert-component mate explode',

  'help.explode.body':
    'Makes an exploded view: the components are drawn apart along directions. It is only a display; the true positions of the components do not change.\n\n- Tick the "components to move", choose the "direction" (an axis of the assembly, or an element of a component) and the "distance", and press "Add step"; the displacements of the steps add up.\n- "Explode" opens it and "Collapse" returns to the assembled picture exactly; opening and collapsing are half a second of animation, reversible, and one undo step works.\n- Tick "Show explode lines": every component that is moved has a dashed line from the middle of its parts where they are assembled through where each step puts it (as many legs as steps); it is a display choice, not kept in the file.\n- Steps can be edited ("Edit", "Update step"), reordered with "Up" and "Down", and deleted.\n- Nothing can be moved and no mate edited while it is open; press "Collapse" first. STEP output is always the assembled positions.\n- "Exploded views": an assembly can have several explodes (one to show how it goes together, one to take it apart, for example); the list chooses the one to show and edit, "Add one" and "Delete this one" add and delete, and the name can be changed; the steps, the explode lines and the animation belong to the one shown only, and are kept in the file (Undo takes back adding, deleting, renaming and switching).\n- Limits: only top-level components can be moved.',

  'help.explode.keywords': 'explode exploded view collapse steps',

  'help.explode.see': 'bom interference mate',
  'help.measureAssembly.summary': 'Measures distances and angles between the elements you pick in the assembly.',

  'help.measureAssembly.body':
    'Measures distances and angles between the elements picked in the assembly, in assembly coordinates.\n\n- Click elements in the 3D window (faces, edges, vertices, on different components if you like); after two are picked, picking another starts over, and picking an element again takes it off.\n- One element: a face gives its area, an edge its length, a circle its radius and diameter, a vertex its coordinates. Two elements: the shortest distance (0 when they touch), with ΔX, ΔY, ΔZ for two vertices; the angle is the acute one (0 to 90 degrees).\n- "Done" or Esc closes it.\n- The STL meshes a part file shows are drawn with its components (mirrored ones too) and can be measured: mesh planes, mesh circles and corners, in assembly coordinates.',

  'help.measureAssembly.keywords': 'measure assembly distance angle area radius coordinates STL mesh',

  'help.measureAssembly.see': 'measure-part clearance interference',
  'help.clearance.summary': 'Checks that the smallest gap between components is large enough.',

  'help.clearance.body':
    'Checks whether the least clearance between components is enough, and works out the room a component has to be taken out.\n\n- Type a "Least clearance" and press "Check": it lists the pairs of components closer than that, with their distance (the exact shortest distance); touching is 0, sharing volume is marked "interference"; the place of the nearest points is listed too.\n- "Room to move": select a component first, choose a direction and a length, and press "Work out": how far it can move along that direction before it touches another component, and which one; when it already overlaps, it says it cannot move that way.\n- When the assembly was changed after the check, the result is stale; check again.',

  'help.clearance.keywords': 'clearance gap distance room to move interference',

  'help.clearance.see': 'interference check-assembly move-component',
  'help.interference.summary': 'Finds the volume where components overlap (touching does not count).',
  'help.interference.body':
    'Assembly > Interference Detection: the window lists each pair of components that share volume, how much, and where (a point on the overlap itself and the size of its box, mm; the centre of mass of a ring or of pieces round an axis is in empty space, so it is not used; pieces apart are counted, "in N places"). In the 3D view the overlap is red with a numbered red ring round each piece; the ring keeps its size on the screen, so even a tiny overlap is found in the whole view.\n\n- Click a pair in the table (or its ring in the 3D view): the view zooms to it, its two components turn see-through so the red inside them shows, and the others are drawn as "Non-interfering components" says: transparent, wireframe, hidden or as they are. Click it again, or Show all, to list them all. Previous View (Ctrl+Shift+Z) goes back to the view before the zoom.\n- Each pair has Zoom (to zoom to it again) and Ignore. An ignored interference is neither listed nor drawn; tick "Show ignored interferences" to list it greyed and Unignore it. Ignoring lasts while this assembly is open and is not saved in the file.\n- After a click in the table, ↑ and ↓ go to the previous and the next pair.\n- With a section open, choosing a pair moves the cut through where it is (along the same axis). The red overlap is not cut by the section and is drawn on top in every display type.\n- By default the unit is the top-level component: a sub-assembly counts as one, and every copy of a pattern or mirror counts on its own.\n- Check "Also check the parts inside sub-assemblies" and every part counts on its own, so the parts inside a sub-assembly are compared with each other too; they are named "sub-assembly › part", and parts of one name in a sub-assembly are told apart by <2>, <3>.\n- Touching is not interference, and an overlap under 0.001 mm³ is not reported. Hidden components are checked, suppressed ones are not. After the model changes the window says so; press Check again.\n\nChecked example: the two sub-assemblies of the golden fixture, each with a locating plate and two pins whose shanks (radius 5) stand in the holes (radius 4) of the plate: checked inside, 4 pairs of about 405.4 mm³ each, 1621.6 in all; not checked inside, none.',
  'help.interference.keywords': 'interference overlap collision sub-assembly inside volume zoom ignore non-interfering transparent location',
  'help.checkAssembly.summary': 'Checks that the geometry of the assembly is valid.',

  'help.checkAssembly.body':
    'Checks the model geometry of each kind of part in the assembly: a table with a row for each part file.\n\n- "Has a problem" means: the validity check did not pass, the shell is not closed (an open edge that belongs to one face only), or the volume is zero or negative.\n- It lists the solids, the faces, the faulty faces, the open edges and the volume; when all is well it says all are fine.\n- Imported STEP files and repaired models need it most; the numbers of the faulty faces are listed.',

  'help.checkAssembly.keywords': 'check geometry validity open edges shell volume',

  'help.checkAssembly.see': 'check-part clearance interference',
  'help.physicalAssembly.summary': 'Works out mass, center of mass and moments of inertia of the assembly.',

  'help.physicalAssembly.body':
    'Works out the mass, volume, surface area, center of mass and moments of inertia of the assembly, put together from the parts by their positions (the exploded view makes no difference).\n\n- The mass is complete only when every part has a material: a part with no material is left out of the total mass, and the window lists its name.\n- It lists the quantity and the mass of each part; parts not yet read are listed by name.\n- The surface area is the sum of the areas of the parts, not the area of the outside of the assembly.\n- Units: mass g, volume mm³, surface area mm², center mm, moments g·mm².',

  'help.physicalAssembly.keywords': 'physical properties assembly mass material center of mass inertia',

  'help.physicalAssembly.see': 'physical-part bom properties',
  'help.bom.summary': 'Makes the bill of materials (quantity, part number, supplier); can be written as CSV.',

  'help.bom.body':
    'Makes the parts list: it counts each kind of part in the assembly; the vendor and part number come from the "File properties" of the part files.\n\n- Two structures: "Parts only" (flattened, sub-assemblies expanded) and "Indented (with sub-assemblies)" (a sub-assembly is one row with its parts indented below it, the quantity being that of each level).\n- Columns: item, name, quantity, vendor, part number, file.\n- The instances of patterns and mirrors count in the quantity; suppressed components are left out, hidden ones are listed; reference parts (derived bodies) are left out.\n- Add the properties "Vendor" and "PartNo" to a part under Tools → File properties; they appear after saving and reopening the assembly.\n- "Export CSV" writes a .csv file to open in Excel.',

  'help.bom.keywords': 'bom parts list quantity part number vendor csv',

  'help.bom.see': 'properties explode physical-assembly',
  'help.patternLinear.summary': 'Repeats components along a direction.',

  'help.patternLinear.body':
    'Copies a component along one or two directions: the seed (the original) and its copies.\n\n- Select the seed component, choose "Direction 1" (the X, Y or Z axis of the assembly, or an element of a component), give the "number of instances (including the seed)" and the "spacing"; "Reverse direction" goes the other way.\n- "Add direction 2" adds another direction, making a grid; the numbers are "row × column".\n- "Instances to skip": numbers separated by commas to leave out.\n- The copies are derived from the seed: move the seed and they follow; hide or suppress it and they vanish; a copy cannot take mates of its own (pick the elements on the seed).\n- A pattern has a limited number of instances at most; the spacing has to be more than 0.\n\nExample: 4 dowels at a spacing of 40: the third is 80 mm from the seed.',

  'help.patternLinear.keywords': 'component pattern linear array seed instances spacing',

  'help.patternLinear.see': 'pattern-circular mirror-component insert-component',
  'help.patternCircular.summary': 'Repeats components around an axis.',

  'help.patternCircular.body':
    'Copies a component round an axis.\n\n- Select the seed component, and choose the "Axis" (the X, Y or Z axis of the assembly, or an element of a component: a straight edge, a cylindrical face or circular edge, a plane).\n- The "number of instances (including the seed)" and the "angle"; with "Equal spacing (the angle is the total)" the angle is shared by all the instances. "Reverse direction" turns the other way.\n- "Instances to skip" leaves some out.\n- The copies are derived from the seed, as in the linear pattern.\n\nExample: 4 dowels about the Z axis of the assembly, angle 90: 90° each turn.',

  'help.patternCircular.keywords': 'component pattern circular array axis angle seed',

  'help.patternCircular.see': 'pattern-linear mirror-component insert-component',
  'help.mirrorComponent.summary': 'Mirrors components.',

  'help.mirrorComponent.body':
    'Mirrors a component to the other side of a mirror plane as a rigid mirror image.\n\n- Select the component and choose the "Mirror plane": the front, top or right datum plane.\n- The mirror image is not saved in a file of its own: it is worked out from the original when the file is opened; it follows the original.\n- A mirror image is a row of its own in the parts list; it cannot take mates of its own.',

  'help.mirrorComponent.keywords': 'mirror component symmetric image parts list',

  'help.mirrorComponent.see': 'pattern-linear pattern-circular bom',
  'help.fixComponent.summary': 'Holds the component where it is, whatever the mates say.',

  'help.fixComponent.body':
    'Fixes a component at its present position: neither mates nor dragging move it.\n\n- The first component put into an assembly is fixed at the origin automatically; (f) before the name in the tree means fixed.\n- A fixed component cannot be dragged or turned, and the panel says it is fixed.\n- Use "Float" to make it movable again.',

  'help.fixComponent.keywords': 'fix component position origin',

  'help.fixComponent.see': 'float-component mate move-component',
  'help.floatComponent.summary': 'Lets a fixed component be moved by mates and by dragging.',

  'help.floatComponent.body':
    'Lets a fixed component be moved by mates and dragging.\n\n- (-) before the name in the tree means it can move.\n- A floating component is positioned by mates; in the directions no mate restrains it, it can be dragged freely.',

  'help.floatComponent.keywords': 'float component free move',

  'help.floatComponent.see': 'fix-component mate move-component',

  // ---------------------------------------------------------------- right-click menus (ADR 0176)
  'help.editFeature.summary': 'Opens the PropertyManager of the feature right-clicked: its row in the tree, or a face, edge or vertex it made in the graphics area.',
  'help.editFeature.body':
    'Right-click a feature in the tree, or a face, edge or vertex in the graphics area, and the menu lists what can be done to it; the commands are the same as the tree\'s.\n\n- Face: Edit Feature, Edit Sketch, Sketch on this face (planar ones only), Hide Body, Appearance (on this face), Suppress, Measure.\n- Edge: the same, plus Fillet and Chamfer with this edge already in them.\n- Vertex: Edit Feature, Measure.\n- Empty space: Zoom to Fit, Normal To, the standard views, the selection filter.\n- The right click selects what is under the pointer first; when it is already among what is selected, the selection stays as it is. The selection filter (F5) holds for the right click too.\n- In a sketch: select entities and right-click to add relations, Smart Dimension, construction, Select Chain, Delete, Exit Sketch; with a drawing tool on, "End the current tool" and the Quick Snaps.\n- Assembly: on a component, Open Part, Mate, Move, Rotate, Fix or Float, Hide, Transparent, Suppress, Delete.',
  'help.editFeature.keywords': 'right click context menu edit feature face edge vertex',
  'help.editFeature.see': 'edit-feature-sketch suppress-feature toggle-visibility measure-part fillet chamfer concept.selection',
  'help.editFeatureSketch.summary': 'Opens the sketch the right-clicked feature was made from (the first one of a sweep or a loft).',
  'help.editFeatureSketch.keywords': 'right click edit sketch profile',
  'help.suppressFeature.summary': 'Suppresses the right-clicked feature: it stays in the tree but is not computed.',
  'help.suppressFeature.keywords': 'right click suppress',
  'help.toggleVisibility.summary': 'Hides or shows the right-clicked body (a face or edge in the graphics area), sketch or reference geometry.',
  'help.toggleVisibility.keywords': 'right click hide show body',
  'help.deleteFeature.summary': 'Deletes the right-clicked feature (asking first about the features that use it).',
  'help.deleteFeature.keywords': 'right click delete feature',
  'help.openComponent.summary': 'Opens the part file of the right-clicked component (the sub-assembly, for one).',
  'help.openComponent.keywords': 'right click open part component',
  'help.relinkComponent.summary': 'Points the right-clicked component at another part file.',
  'help.relinkComponent.keywords': 'right click replace part file missing',
  'help.lockComponentLink.summary': 'Locks the link of the right-clicked component: the part file is not followed when it changes.',
  'help.lockComponentLink.keywords': 'right click lock link part file external reference',
  'help.unlockComponentLink.summary': 'Updates the link of the right-clicked component: reads the part file again and follows the newest one.',
  'help.unlockComponentLink.keywords': 'right click update link part file reread',
  'help.detachComponentLink.summary': 'Detaches the link of the right-clicked component: the part file is no longer read (the cost is said first).',
  'help.detachComponentLink.keywords': 'right click detach link part file external reference',
  'help.hideComponent.summary': 'Hides or shows the right-clicked component; a hidden one still takes part in the mates.',
  'help.hideComponent.keywords': 'right click hide show component',
  'help.transparentComponent.summary': 'Draws the right-clicked component see-through, or opaque again.',
  'help.transparentComponent.keywords': 'right click transparent component',
  'help.suppressComponent.summary': 'Suppresses the right-clicked component (not loaded, not solved), or brings it back.',
  'help.suppressComponent.keywords': 'right click suppress component',
  'help.deleteComponent.summary': 'Deletes the right-clicked component (asking first).',
  'help.deleteComponent.keywords': 'right click delete component',
  'help.sketchDelete.summary': 'Deletes the entities, dimensions or relations selected in the sketch.',
  'help.sketchDelete.keywords': 'right click delete sketch entity',
  'help.sketchSelectChain.summary': 'Selects the whole chain of curves joined end to end to the selected lines, arcs and circles.',
  'help.sketchSelectChain.keywords': 'right click select chain sketch contour',
  'help.sketchEndTool.summary': 'Ends the drawing tool that is on and goes back to selecting (the same as Esc).',
  'help.sketchEndTool.keywords': 'right click end tool select',

  // ---------------------------------------------------------------- sketch
  'help.construction.summary': 'Switches the selected entities to construction geometry (dashed, not part of the outline).',

  'help.construction.body':
    'Switches the selected sketch elements to construction geometry (dashed): they help to position things, but they are not part of the outline and are not extruded.\n\n- Select elements, then press; when all of them are construction lines already, one press turns them back into ordinary lines.\n- A centerline (the axis of a revolve) is construction geometry too.',

  'help.construction.keywords': 'construction geometry dashed centerline helper line',

  'help.construction.see': 'sketch exit-sketch revolve',
  'help.exitSketch.summary': 'Leaves the sketch, keeping the changes, and goes back to making features.',

  'help.exitSketch.body':
    'Leaves the sketch: the changes are saved and you are back at designing features; the feature tree gains a row for the sketch.\n\n- The green ✔ in the corner of the 3D window does the same.\n- To take back what you did in the sketch, use Undo.',

  'help.exitSketch.keywords': 'exit sketch finish confirm',
  'help.exitSketch.see': 'sketch',
  'help.toolLine.summary': 'Draws a line: click the start, click the end; keep going for a chain, Esc or a double-click ends it.',
  'help.toolLine.body':
    '- The start can snap to sketch points, the origin and the edges and vertices of the model; next to the cursor you see what it is (coincident, midpoint, model end point…).\n- A line within 3° of horizontal or vertical gets a horizontal or vertical relation; one in the direction of another line gets collinear, parallel or perpendicular; one drawn from the end of an arc along its tangent gets tangent.\n- When the cursor is level or plumb (within 5 pixels) with another sketch point, a gray dotted line appears and the alignment relation is added.\n- Drawing back to the first point closes the chain and ends it.',
  'help.toolLine.see': 'concept.sketch-snaps',
  'help.toolCenterline.summary': 'Draws a centerline (construction geometry), which can be an axis of revolution or a mirror line.',

  'help.toolCenterline.body':
    'In a sketch choose Sketch → Centerline: click to set the start, click again to set the end, and press Esc to finish.\n\n- A centerline is construction geometry (dashed): it is not part of the outline and is not extruded.\n- Use it as the axis of a revolve, or as the mirror line of the sketch "Mirror".\n- The start and the end can snap to sketch points, the origin, and edges and vertices of the model; see "Sketch snaps and inference".',

  'help.toolCenterline.keywords': 'centerline axis construction revolve axis mirror line',

  'help.toolCenterline.see': 'tool-line tool-mirror revolve',
  'help.toolRect.summary': 'Draws a rectangle from two opposite corners; its sides get horizontal and vertical relations.',

  'help.toolRect.body':
    'Click to set the first corner and click again to set the opposite corner; the rectangle is drawn (no dragging between the two clicks).\n\n- The four sides get horizontal and vertical relations automatically, so the rectangle is always upright; dimensions (with "Smart dimension") decide its size and place.\n- The corners can snap to sketch points, the origin, and edges and vertices of the model; see "Sketch snaps and inference".\n- To center it on the origin use "Center rectangle".',

  'help.toolRect.keywords': 'rectangle corner diagonal horizontal vertical',

  'help.toolRect.see': 'tool-centerRect tool-dimension concept.sketch-snaps tool-line sketch',
  'help.toolCenterRect.summary': 'Draws a rectangle from its center and a corner.',

  'help.toolCenterRect.body':
    'Click to set the center of the rectangle (the origin of the coordinates, for example) and click again to set a corner.\n\n- The rectangle is symmetric about its center, and the four sides get horizontal and vertical relations automatically.\n- The center can snap to the origin, sketch points and points of the model, so the rectangle is centered on it.',

  'help.toolCenterRect.keywords': 'center rectangle symmetric origin',

  'help.toolCenterRect.see': 'tool-rect tool-dimension concept.sketch-snaps tool-line sketch',
  'help.toolCircle.summary': 'Draws a circle: click the center, then the radius.',

  'help.toolCircle.body':
    'Click to set the center and click again to set the radius.\n\n- The center can snap to sketch points, the origin and points of the model (the center of a hole, for example).\n- Use "Smart dimension" to give the diameter and then the place of the center.\n- A circle is used for extruding (a cylinder); the "Hole" feature uses single points, not circles.',

  'help.toolCircle.keywords': 'circle center radius diameter',

  'help.toolCircle.see': 'tool-perimeterCircle tool-dimension concept.sketch-snaps tool-line sketch',
  'help.toolPerimeterCircle.summary': 'Draws a circle through three points on its circumference.',

  'help.toolPerimeterCircle.body':
    'Click three times, on three points of the circle: the first, the second, the third.\n\n- Three points on one line make no circle, and it says "Three points are collinear, cannot make a circle".\n- To draw by the center and the radius use "Circle".',

  'help.toolPerimeterCircle.keywords': 'perimeter circle three points circle',

  'help.toolPerimeterCircle.see': 'tool-circle tool-threePointArc concept.sketch-snaps tool-line sketch',
  'help.toolArc.summary': 'Draws an arc from its center, start and end.',

  'help.toolArc.body':
    'Click to set the center, click to set the start (which decides the radius) and click to set the end.\n\n- The two ends of the arc are sketch points, and other elements can join them.\n- The start and the end can snap to sketch points and points of the model.\n- The other ways: the "Tangent arc" (continuing from the end of a line or arc) and the "Three-point arc" (start, end, a point on the arc).',

  'help.toolArc.keywords': 'arc center start end',

  'help.toolArc.see': 'tool-tangentArc tool-threePointArc concept.sketch-snaps tool-line sketch',
  'help.toolTangentArc.summary': 'Draws an arc tangent to a line or arc at its end point.',

  'help.toolTangentArc.body':
    'Click the end of a line or arc and click again to set the end: an arc tangent to that line or arc is drawn, with a tangent relation added automatically.\n\n- The start has to be the end of a line or arc; otherwise it says "A tangent arc must start at the end of a line or arc".\n- Use it for outlines that join smoothly, such as a line, an arc and a line.',

  'help.toolTangentArc.keywords': 'tangent arc end smooth outline',

  'help.toolTangentArc.see': 'tool-arc tool-threePointArc concept.sketch-snaps tool-line sketch',
  'help.toolThreePointArc.summary': 'Draws an arc from its start, end and a point on it.',

  'help.toolThreePointArc.body':
    'Click to set the start, click to set the end and click a point on the arc: the arc through the three points is drawn.\n\n- Three points on one line make no arc, and it says "Three points are collinear, cannot make an arc".\n- Put the start and the end where the arc has to join, then pull out the bulge with the third.',

  'help.toolThreePointArc.keywords': 'three point arc start end point on arc',

  'help.toolThreePointArc.see': 'tool-arc tool-tangentArc concept.sketch-snaps tool-line sketch',
  'help.toolPoint.summary': 'Places a point.',

  'help.toolPoint.body':
    'Click to place a point.\n\n- "Hole" (and the screw boss, the snap hook and the vent) use the single points of a sketch as positions, not the ends of lines or centers of circles.\n- A point can snap to the origin and points of the model, and can be positioned with dimensions.\n- A single point is not part of an outline and is not extruded.',

  'help.toolPoint.keywords': 'point hole position location',

  'help.toolPoint.see': 'hole screw-boss concept.sketch-snaps tool-line sketch',
  'help.toolText.summary': 'Places vector text contours in the sketch plane for embossing or engraving.',
  'help.toolText.body':
    'Click to set the anchor position and place vector text contours.\n\n- Configure text content, font height, rotation angle, alignment, bold, and italic in the PropertyManager.\n- Closed contours can be extruded directly into embossed bosses or engraved cuts.\n- Use the "Dissolve Text" button to convert text entities into standard geometric lines and arcs.',
  'help.toolText.keywords': 'text font emboss engrave height angle dissolve',
  'help.toolText.see': 'tool-dimension tool-line sketch extrude extrude-cut',
  'help.toolDimension.summary': 'Dimensions: pick one or two entities, click to place, type the value and press Enter.',
  'help.toolAutoDimension.summary': 'Preview and apply driving dimensions to an under-defined planar sketch.',
  'help.toolAutoDimension.body': 'Choose the sketch origin or a horizontal or vertical construction line. A construction line uses its start point for X and Y distances and its direction for angles. Select the kinds of dimensions to propose, then preview. Dashed dimensions show the candidates. Red candidates did not safely reduce freedom. Uncheck any accepted candidates you want to omit, then apply the checked dimensions together. Esc cancels the preview. One Undo removes the batch. The preview can leave some freedoms open, including spline control points and dimensions that would be zero.',
  'help.toolAutoDimension.keywords': 'auto dimension define datum preview driving freedom',
  'help.toolAutoDimension.see': 'tool-dimension sketch',
  'help.toolDimension.body': '- Pick a line for its length; a circle for its diameter and an arc for its radius (arc length: "Dimension arc length" in the panel); two lines for the angle; two points for the distance.\n- Where two lines really cross (both are drawn up to it) can be picked too: it becomes a point, with an intersection relation, only when the dimension is placed, and Esc leaves nothing behind. Where lines would meet on their extensions, and where a line crosses a circle or an arc, do not snap yet.\n- A dimension that would over-define the sketch becomes a driven dimension, shown in gray italics in parentheses, only showing what is measured; the dimension list in the panel can switch it between driven and driving.\n- Double-click a dimension to change it; the box takes an expression or an equation variable.',
  'help.toolSlot.summary': 'Draws the outline of a slot from two centers and a width.',

  'help.toolSlot.body':
    'Click to set the first center, click to set the second center, move the mouse to decide the width and click to finish.\n\n- The outline of a slot is two lines and two half circles: the sides are tangent to both arcs and the arcs have equal radii; the five freedoms that are left (the places of the two centers and the width) are decided with dimensions.\n- The two centers can snap to sketch points and points of the model.',

  'help.toolSlot.keywords': 'slot oblong centers width',

  'help.toolSlot.see': 'tool-circle tool-dimension concept.sketch-snaps tool-line sketch',
  'help.toolPolygon.summary': 'Draws a regular polygon; the number of sides and inscribed or circumscribed are set in the panel.',

  'help.toolPolygon.body':
    'Click to set the center of the polygon and click again to set the size and the direction.\n\n- The panel on the left sets the "number of sides" (6 at first) and "inscribed / circumscribed": when circumscribed the second click is the middle of a side, otherwise a corner.\n- The polygon is a construction circle, corners on the circle and equal sides; the four freedoms that are left (center, size, turn) are decided with dimensions.',

  'help.toolPolygon.keywords': 'polygon regular sides inscribed circumscribed hexagon',

  'help.toolPolygon.see': 'tool-circle tool-dimension concept.sketch-snaps tool-line sketch',
  'help.toolSketchFillet.summary': 'Rounds the corner of two lines (sketch fillet).',

  'help.toolSketchFillet.body':
    'Rounds the corner of two lines: click the corner point where two lines meet, or click the two lines in turn.\n\n- The panel on the left sets the "fillet radius" (5 at first); it has to be more than 0.\n- The two lines are shortened to where the arc touches them and the arc is tangent to both; the corner stays where it was as a virtual sharp, so a dimension that was given to the corner still holds. The radius itself is a dimension.\n- When the radius is too big and the arc would run beyond the length of a line, it says so and does nothing.\n- This is the fillet of a sketch; edges of a part are rounded with the "Fillet" feature.',

  'help.toolSketchFillet.keywords': 'sketch fillet round corner radius virtual sharp',

  'help.toolSketchFillet.see': 'tool-sketchChamfer fillet tool-trim',
  'help.toolSketchChamfer.summary': 'Bevels the corner of two lines (sketch chamfer).',

  'help.toolSketchChamfer.body':
    'Chamfers the corner of two lines: click the corner point where two lines meet, or click the two lines in turn.\n\n- The panel on the left sets the two "chamfer distances" (5 each at first): how far back along each line from the corner; they can differ, and have to be more than 0.\n- The two lines are shortened to those two points and joined by a new line; the corner stays where it was as a virtual sharp, and the two distances are dimensions measured from it.\n- When a distance is too big and would run beyond the length of a line, it says so and does nothing.\n- This is the chamfer of a sketch; edges of a part are chamfered with the "Chamfer" feature.',

  'help.toolSketchChamfer.keywords': 'sketch chamfer bevel corner distance virtual sharp',

  'help.toolSketchChamfer.see': 'tool-sketchFillet chamfer tool-trim',
  'help.sketchCurvature.summary': 'Shows a row of teeth square off a sketch curve, whose length says how sharply it bends there and whether a join is smooth.',
  'help.sketchCurvature.body': 'Select one or more curves (spline, Bezier, arc, circle, ellipse, offset curve) and press "Curvature Comb", or right-click a curve. Press it again to turn it off. A line has no curvature and shows none.\n\nHow to read it:\n\n- The longer the tooth, the sharper the bend there (curvature = 1 / radius). Teeth stand on the outside of the bend; where they change sides is an inflection.\n- When the line over the tips is smooth, so is the curve; bumps in it are waves in the curve.\n- At a join, teeth of equal length on both sides mean equal curvature (G2). A sudden change of length means the curves are only tangent. Teeth in different directions mean a corner.\n- On a spline through points the length often jumps at a point. That is the curve itself: it is only tangent there.\n\nAll curves shown use one scale, so they can be compared. The scale is chosen when combs are turned on or curves are added or taken away, and then kept, so dragging a point shows what it does. The panel sets the length and the number of the teeth and lists the smallest radius of each curve; on splines and ellipses its place is marked as well. Teeth that are too long are drawn up to a limit, and the line over them is red there.\n\nThe comb is only a display. It does not change the sketch, is not saved, and is off after you leave the sketch.',
  'help.sketchCurvature.keywords': 'curvature comb smooth fair smallest minimum radius inflection G2 spline',
  'help.sketchCurvature.see': 'tool-bezier tool-split sketch',
  'help.toolSplit.summary': 'Split a line, arc, circle, or spline and keep both pieces.',
  'help.toolSplit.body': 'Select the curve, then pick a cut on it. For a circle or a closed spline, pick two distinct cuts. Hover to preview and press Esc to cancel. The first piece keeps the original ID. Whole lengths and midpoints are removed, and an existing line equality applies to the first piece. Blocked and model-linked curves cannot be split. Undo restores the original curve and its constraints in one step.\n\nSplines:\n\n- The shape does not change. A cut near a crossing with a line, arc, circle or another spline, or near a point the spline goes through, snaps to it.\n- A Bézier becomes two Béziers that stay tangent at the cut.\n- A spline through points becomes two pieces drawn by control points. The points it went through, and the dimensions on them, are kept, but dragging a control point later does not keep it smooth.\n- Dimensions and relations on control points that the cut replaces are removed, and a message says so.\n- Unlink a linked sketch pattern before splitting a spline that belongs to it.',
  'help.toolSplit.keywords': 'split divide break cut curve segment spline Bézier',
  'help.toolSplit.see': 'tool-trim tool-extend',
  'help.toolTrim.summary': 'Trims: click a piece of a line between crossings to remove it.',

  'help.toolTrim.body':
    'Click the stretch to trim away: on a line, arc, circle or spline, the part between the nearest two crossings (or ends) is removed.\n\n- When a stretch in the middle goes, the curve is split in two; the second piece takes over the horizontal, vertical, parallel, perpendicular and collinear relations, and the two pieces of an arc have equal radii. The new ends lie on the curves that cut them off.\n- A curve with no crossing at all is deleted with one click.\n- The length and the equalities of the whole curve go (it is not one whole curve any more).\n\nSplines and Bézier curves:\n\n- What is left keeps its shape. With a stretch in the middle gone there are two curves; a closed spline becomes an open one.\n- Where a line, arc or circle cuts it, the new end follows that curve from then on; where the cut is at the end point of another curve, the two share that point.\n- A spline can cut other curves too, but a new end that lies on a spline does not follow it, and a message says so.\n- A spline through points is drawn by control points afterwards. The points it went through are kept, but dragging a control point later does not keep it smooth.\n- A curve that only touches is no crossing, and neither is the spline crossing itself or an ellipse.\n- A spline that an offset curve follows, that belongs to a linked pattern or that follows the model has to be freed first; an offset curve itself cannot be trimmed.',

  'help.toolTrim.keywords': 'trim cut crossing segment',

  'help.toolTrim.see': 'tool-extend tool-sketchFillet concept.sketch-snaps tool-line sketch',
  'help.toolExtend.summary': 'Extends: click the end of a line to lengthen it up to the line in its way; select a curve first and that curve becomes the boundary.',

  'help.toolExtend.body':
    'Click near the end of a line, arc or spline to extend: that end grows until it meets the first curve in its way.\n\n- For a free endpoint, the new end lies on the target curve; the old endpoint and its relations, as well as whole-curve length and equality relations, are removed.\n- A shared end is preserved along with its original entity: a collinear line or same-circle arc continues from it. Rectangle neighbors and dimensions stay put. The original length remains its own dimension; the continuation is a separate entity. If an extension already overlaps the path, pick the outermost segment instead.\n- When there is nothing ahead of the end to extend to, it says so too.\n- Select a curve before starting Extend and it is taken as the boundary: the end grows to that curve, crossing any curves in between (an explicit target past a nearer one). With nothing selected, the nearest curve in its way is used, as before. A boundary behind the end, or one the extension does not meet, is refused.\n- Splines and Bézier curves: a separate straight line continues from the end along the tangent. The spline, its points and its dimensions do not change, and the line stays tangent when the spline is dragged. The curvature drops to zero at the join; for a smoother run, adjust the control points instead. A closed spline has no end to extend.\n- A spline can be what another curve is extended to, but an end that lies on a spline does not follow it.\n- Offset curves and ellipses cannot be extended.',

  'help.toolExtend.keywords': 'extend lengthen end meet curve boundary',

  'help.toolExtend.see': 'tool-trim tool-sketchFillet concept.sketch-snaps tool-line sketch',
  'help.toolOffset.summary': 'Offsets the selected entities to one side by a distance.',
  'help.toolOffset.body': 'Select the lines to offset, then press this command; the left panel has the offset distance. Pressed with nothing selected, the top of the panel asks you to select first.\n\nSplines and Bézier curves can be offset too. The offset curve keeps following its original: change the original or the distance dimension and it is worked out again; with the dimension deleted, drag its end to change the distance. It cannot be moved, copied, split or offset on its own, and it is deleted with its original. If the distance is more than the radius where the curve bends most, or the offset would cross itself, the reason is shown instead of a wrong curve. Offset a spline and the lines joined to it separately.',
  'help.toolMirror.summary': 'Mirrors the selected entities about a line.',

  'help.toolMirror.body':
    'Select the elements to mirror first, press this command, and then click the mirror line (a line, which can be a centerline).\n\n- Each point gets a mirrored twin joined by a "symmetric" relation, so the image follows when the originals change; curves are built on the twins (an arc runs the other way round) and a circle\'s radius is kept equal. A point on the axis is its own twin.\n- The relations among the originals are not copied; the symmetry carries them over.\n- Without a selection first it says "Select the elements to mirror first"; when all the selected elements are on the axis it says there is nothing to mirror.\n- It returns to Select after one mirror.',

  'help.toolMirror.keywords': 'sketch mirror symmetric image centerline',

  'help.toolMirror.see': 'tool-centerline tool-offset concept.sketch-snaps tool-line sketch',
  'help.toolMoveEntities.summary': 'Moves the selected entities from a base point to a target point.',
  'help.toolMoveEntities.body':
    'Select the entities first (or right-click one → Move / Copy), then press this command; click the base point, then the target point. Or type ΔX and ΔY in the left panel and press Apply.\n\n- **Keep relations** (off by default): on, the relations and dimensions between the selection and other entities stay, and those entities are brought along; held back by a dimension, the selection stops where the dimension lets it. Off, those relations and dimensions are deleted (a message says how many) and end points shared with entities that are not selected come apart.\n- The relations and dimensions among the selected entities always stay.\n- A point with a Fix relation, entities that follow the model (converted entities, pierce points), the origin and the sketch axes cannot be moved; the reason is given.\n- One move is one undo step; afterwards the tool returns to Select with the moved entities still selected.',
  'help.toolMoveEntities.keywords': 'move translate shift entities keep relations',
  'help.toolMoveEntities.see': 'tool-copyEntities tool-rotateEntities tool-scaleEntities tool-linearPattern tool-mirror',
  'help.toolCopyEntities.summary': 'Copies the selected entities from a base point to a target point.',
  'help.toolCopyEntities.body':
    'Used like Move Entities: base point and target, or ΔX and ΔY and Apply. The originals stay; the copy has points and curves of its own (ordinary geometry even where the originals follow the model).\n\n- With **Keep relations** the relations and dimensions among the selection are copied onto the copy; without, the copy is geometry only.\n- Relations to other entities, and Fix relations, are never copied.',
  'help.toolCopyEntities.keywords': 'copy duplicate entities',
  'help.toolCopyEntities.see': 'tool-moveEntities tool-linearPattern tool-circularPattern',
  'help.toolRotateEntities.summary': 'Turns the selected entities about a center by an angle.',
  'help.toolRotateEntities.body':
    'Select the entities first, then press this command. Click the center, then a point in the start direction and a point in the direction to turn to (the angle between them, counter-clockwise positive); or, after the center, type the angle (degrees) in the panel and press Apply. Copy keeps the originals.\n\n- Horizontal and vertical relations and X/Y dimensions among the selection swap on a turn of 90° or 270°, stay on 180°, and are deleted on any other angle (they no longer hold).\n- A whole number of turns, or an angle that is not a finite number, is refused with the reason.\n- Keep relations means what it means for Move Entities.',
  'help.toolRotateEntities.keywords': 'rotate turn angle entities',
  'help.toolRotateEntities.see': 'tool-moveEntities tool-scaleEntities tool-circularPattern',
  'help.toolScaleEntities.summary': 'Scales the selected entities about a base point by a factor.',
  'help.toolScaleEntities.body':
    'Select the entities first, then press this command. Click the base point, then a reference point and where it goes (the factor is the ratio of their distances to the base point); or, after the base point, type the factor in the panel and press Apply. Copy keeps the originals.\n\n- Length, radius, diameter and arc length dimensions among the selection are multiplied by the factor; angles stay. A dimension given as an expression cannot be multiplied, and the one in the way is named.\n- The factor must be greater than 0; 0, a negative number, something that is not a number, or exactly 1 is refused with the reason.',
  'help.toolScaleEntities.keywords': 'scale factor enlarge shrink entities',
  'help.toolScaleEntities.see': 'tool-moveEntities tool-rotateEntities',
  'help.toolLinearPattern.summary': 'Copies the selected entities several times, evenly spaced in one direction.',
  "help.toolLinearPattern.body": "Select entities, then click a base and the first copy position, or type ΔX/ΔY and apply. Copies exclude the original and must be integers from 1 to 200. A nonparallel second direction is optional; the total may not exceed 200 copies.\n\nCopies are linked to seed points and circle radii by default. Disable Link copies to seed for independent geometry; Keep relations then copies internal relations. Linking supports points, lines, circles, arcs and splines, with a solver size limit based on seed complexity. Unlink ellipses and text.",
  'help.toolLinearPattern.keywords': 'sketch pattern linear array copies',
  'help.toolLinearPattern.see': 'tool-circularPattern tool-copyEntities linear-pattern',
  'help.toolCircularPattern.summary': 'Copies the selected entities several times, evenly turned about a center.',
  "help.toolCircularPattern.body": "Select entities, set copies and total angle, then click the center. At 360° the original and copies are evenly spaced; otherwise the last copy reaches the total angle. Negative angles turn clockwise.\n\nCopies follow seed points and circle radii by default. Disable linking for independent copies. Linking supports points, lines, circles, arcs and splines, including points at the rotation center.",
  'help.toolCircularPattern.keywords': 'sketch pattern circular polar array copies',
  'help.toolCircularPattern.see': 'tool-linearPattern tool-rotateEntities circular-pattern',
  'help.toolConvert.summary': 'Brings the edges or the outline of a face of the model into the sketch as entities that follow the model.',
  'help.toolConvert.body': 'When sketching on a face, press this and click an edge, a face or a vertex of the model: an edge is projected into an entity; a face becomes its outline and holes; a vertex becomes a point. A reference plane, a default plane, a reference axis or a reference point can be clicked too, in the tree or the graphics area: a plane or an axis becomes a construction line in the sketch (a plane where it crosses the sketch plane; one parallel to it cannot), an axis square to the sketch and a reference point a point, all following the reference geometry; only reference geometry made before the sketch can be taken. These entities are purple, their place is the model\'s, and they move when the model changes; if the edge is gone the sketch reports "missing reference".\n\nYou do not have to press it: moving the cursor onto an edge of the model while drawing also works, see "Sketch Snaps and Inference".\n- Click an **earlier** sketch in the tree: its lines, circles, arcs and free points come in as construction entities that follow that sketch (circles and arcs only when the two planes are parallel). Sketches before this one that are shown are snapped to as well.',
  'help.toolConvert.see': 'concept.sketch-snaps tool-pierce',
  'help.toolPierce.summary': 'Puts a point where an edge of the model that crosses the sketch plane goes through it.',

  'help.toolPierce.body':
    'Places a point where an edge of the model, square to the sketch plane, pierces the sketch plane.\n\n- Press this command and click, in the view, a straight edge that goes through the sketch plane; a point appears where it passes through.\n- The point is a reference that follows the model: it moves when the model changes, and the sketch reports "lost reference" when the edge is gone.\n- Use it to find where the axis of a hole or the center line of a post meets the sketch plane.\n- A curve can be clicked too (an arc, a spline, a helix): a point goes at each place it passes through the sketch plane; when the model changes, each point follows the crossing nearest where it was.\n- Click an earlier sketch in the tree: a point goes at each place one of its lines, circles or arcs passes through the plane of this sketch, following it.',

  'help.toolPierce.keywords': 'pierce point edge through sketch plane reference',

  'help.toolPierce.see': 'tool-convert concept.sketch-snaps hole',

  'help.toolIntersect.summary': 'Draws the curves where the sketch plane meets the model, as sketch geometry that follows the model.',

  'help.toolIntersect.body':
    'In a sketch, press it and pick faces or edges of the model in the graphics area; the tool works out where the sketch plane crosses them and builds lines or splines on the sketch.\n\n- A plane of the model crossing the sketch plane gives one line; curved faces and spline edges are sampled and projected into spline geometry.\n- The geometry remembers its source: when the model changes, it is recomputed and keeps its fix constraint.\n\nUnlike "Convert entities", which projects the picked edges themselves onto the sketch plane, this tool works out the intersection of a face with the sketch plane.',

  'help.toolIntersect.keywords': 'intersection convert entities projection spline sketch',

  'help.toolIntersect.see': 'tool-convert tool-pierce concept.selection',

  // ---------------------------------------------------------------- edit and view
  'help.undo.summary': 'Undoes the last change.',

  'help.undo.body':
    'Takes back the last change.\n\n- Shortcut Ctrl+Z; the "Undo" button is visible on every tab (gray means there is nothing to take back).\n- Each command is one undo step: a feature, a sketch operation (fillet, trim, mirror …), a move of a component each count as one.',

  'help.undo.keywords': 'undo step back Ctrl+Z',

  'help.undo.see': 'redo rebuild shortcuts',
  'help.redo.summary': 'Does again what was undone.',

  'help.redo.body':
    'Does again the change that was just taken back.\n\n- Shortcut Ctrl+Y; the "Redo" button is visible on every tab (gray means there is nothing to do again).',

  'help.redo.keywords': 'redo again Ctrl+Y',

  'help.redo.see': 'undo rebuild shortcuts',
  'help.rebuild.summary': 'Rebuilds the whole part.',

  'help.rebuild.body':
    'Recalculates the whole part: every feature is worked out again in order.\n\n- Normally it recalculates automatically after each change; use this command to force one more recalculation.\n- A feature that cannot be worked out turns red in the tree, the bottom of the window says "N errors", and "Why the error?" in the right-click menu of the row explains.\n\n- If the geometry kernel stops during a computation (the underlying library itself failing, not a message about a feature), a new kernel takes over and the model is recomputed; the model is not changed, and you are told.\n- After two in a row it does not recompute by itself: the notice names the feature, and the view keeps the last result. Undo the last action or suppress that feature, and the next change tries again.',

  'help.rebuild.keywords': 'rebuild recalculate regenerate errors',

  'help.rebuild.see': 'undo concept.feature-tree',
  'help.fit.summary': 'Changes the view so that the whole model can be seen.',


  'help.fit.keywords': 'fit zoom view show all',

  'help.fit.see': 'view-iso view-front concept.overview',

  'help.filterBar.summary': 'Shows or hides the Selection Filter bar (a single choice, as in SolidWorks). F5.',

  'help.filterBar.body':
    'The Selection Filter bar lists faces / edges / vertices / planes as a single choice: click one kind and only that kind can be picked; clicking it again changes nothing.\n\n- The bar is hidden at first; press F5 to show it, F5 again or the ✕ on the bar to hide it.\n- Only a part window has the bar; an assembly does not.\n- The filter narrows what a command in progress asks for; it never widens it.',

  'help.filterBar.keywords': 'selection filter bar F5 single choice',

  'help.filterBar.see': 'clear-filters concept.selection',

  'help.clearFilters.summary': 'Clears the selection filters: every kind is pickable again. F6.',

  'help.clearFilters.body':
    'Press F6 or the Clear button on the filter bar to make faces, edges, vertices and planes all pickable again.\n\n- As SolidWorks\' Clear Selection Filters.\n- The bar stays; press F5 to hide it too.',

  'help.clearFilters.keywords': 'clear selection filters F6 all',

  'help.clearFilters.see': 'filter-bar concept.selection',
  'help.viewFront.summary': 'Shows the front view.',

  'help.viewFront.body':
    'Switches to the front view: seen from the front, orthographic (no perspective).\n\n- Clicking the "Front" face of the view cube at the top right of the 3D window does the same.\n- Dragging with the middle button (the wheel) turns the model freely, and the view cube turns with it.',

  'help.viewFront.keywords': 'front view orthographic',

  'help.viewFront.see': 'view-top view-right view-iso',
  'help.viewTop.summary': 'Shows the top view.',

  'help.viewTop.body':
    'Switches to the top view: seen from above, orthographic (no perspective).\n\n- Clicking the "Top" face of the view cube does the same.',

  'help.viewTop.keywords': 'top view orthographic',

  'help.viewTop.see': 'view-front view-right view-iso',
  'help.viewBack.summary': 'Shows the back view.',

  'help.viewBack.body': 'Switches to the back view: seen from behind (the other way from the front), orthographic (no perspective).\n\n- Shortcut Ctrl+2, as in SolidWorks.',

  'help.viewBack.keywords': 'back view rear orthographic',

  'help.viewBack.see': 'view-front concept.view',
  'help.viewBottom.summary': 'Shows the bottom view.',

  'help.viewBottom.body': 'Switches to the bottom view: seen from below (the other way from the top), orthographic (no perspective).\n\n- Shortcut Ctrl+6, as in SolidWorks.',

  'help.viewBottom.keywords': 'bottom view underside orthographic',

  'help.viewBottom.see': 'view-top concept.view',
  'help.viewLeft.summary': 'Shows the left view.',

  'help.viewLeft.body': 'Switches to the left view: seen from the left (the other way from the right), orthographic (no perspective).\n\n- Shortcut Ctrl+3, as in SolidWorks.',

  'help.viewLeft.keywords': 'left view side orthographic',

  'help.viewLeft.see': 'view-right concept.view',
  'help.viewRight.summary': 'Shows the right view.',

  'help.viewRight.body':
    'Switches to the right view: seen from the right, orthographic (no perspective).\n\n- Clicking the "Right" face of the view cube does the same.',

  'help.viewRight.keywords': 'right view orthographic',

  'help.viewRight.see': 'view-front view-top view-iso',
  'help.viewIso.summary': 'Shows the isometric view.',

  'help.viewIso.body':
    'Switches to the isometric view: seen obliquely from above, three faces can be seen at once.\n\n- It is the usual view for checking a shape while making features, and for seeing which face to click before sketching on it.\n- It is orthographic, without perspective.',

  'help.viewIso.keywords': 'isometric view 3d',

  'help.viewIso.see': 'view-front view-top fit',
  'help.viewNormal.summary': 'Normal To: looks squarely at the sketch plane or a selected plane; pressed again it flips to the far side; with nothing selected it turns to the standard view nearest to the current one.',

  'help.viewNormal.body':
    'Normal To: turns the view to look squarely at the sketch plane being edited.\n\n- Use it while sketching, so that the elements are not distorted by an oblique view.\n- Outside a sketch, select a reference plane or a flat face first, then press Normal To (Ctrl+8) to look straight at it.\n- While already looking straight at the plane, pressing again flips to the far side (and back).\n- With nothing selected, it turns to the standard view nearest to the current one (front, back, top, bottom, left, right); pressed while already straight along one, it goes to the other side.',

  'help.viewNormal.keywords': 'normal to view sketch plane square flip far side isometric',

  'help.viewNormal.see': 'sketch view-front fit view-iso',
  'help.drwStandard.summary': 'Places the front, top and right views at once.',
  'help.drwStandard.keywords': 'standard views front top right layout',
  'help.drwOpenPart.summary': 'Opens the part or assembly the drawing shows (the chosen view\'s, else the first view\'s); "Return to Drawing" in the part comes back.',
  'help.drwOpenPart.keywords': 'open part back to part switch document return to drawing model',
  'help.openDrawingPart.summary': 'Opens the part or assembly a drawing shows; the drawing\'s tree also has "Open part" at its top.',
  'help.openDrawingPart.keywords': 'open part back to part switch document return to drawing model',
  'help.drwProjected.summary': 'Draws projected views out of the chosen view; off a corner, the isometric from that corner, which turns with its parent.',
  'help.drwProjected.body': 'An isometric has a turn button in its upper right corner. Press it (it lights up), then drag anywhere in the view to turn it as you like (Shift-drag turns it in the sheet); the view is previewed from the part’s mesh while you turn. Press the button again (or Enter) to keep the direction, as one step of undo; Esc lets the turn go. Right-click, Reset Orientation, takes the turn back. The name under a view (Top, Left, Isometric…) is not drawn by default: choose the view and tick Show view name in the properties panel, view by view. The names of section and detail views are always drawn.',
  'help.drwProjected.keywords': 'projected view orthographic first angle third angle isometric rotate turn reset orientation view name caption label show name',
  'help.drwSection.summary': 'Draw a section line on a view, then drag the section view where it goes.',
  'help.drwSection.keywords': 'section cut view',
  'help.drwDetail.summary': 'Draw a circle on a view to show what is inside it enlarged.',
  'help.drwDetail.keywords': 'detail view enlarged',
  'help.drwAutoscale.summary': 'Chooses a scale at which all the views and dimensions fit on the sheet.',
  'help.drwAutoscale.keywords': 'scale fit sheet',
  'help.drwDimension.summary': 'A line (its length), a circle (its diameter) or two elements (distance, angle), then a click to place it; ▾ and right-click give the other kinds.',
  'help.drwDimension.keywords': 'dimension smart length distance diameter radius angle right-click',
  'help.drwDimension.see': 'drw-dim-horizontal drw-dim-vertical drw-dim-aligned drw-dim-angle drw-dim-radius drw-dim-diameter concept.drawing-dimensions',
  'help.drwDimHorizontal.summary': 'Across the sheet only: the width of a line, or the horizontal distance between vertices, lines, circles.',
  'help.drwDimHorizontal.keywords': 'horizontal dimension distance width',
  'help.drwDimHorizontal.see': 'drw-dimension',
  'help.drwDimVertical.summary': 'Up the sheet only: the height of a line, or the vertical distance between vertices, lines, circles.',
  'help.drwDimVertical.keywords': 'vertical dimension distance height',
  'help.drwDimVertical.see': 'drw-dimension',
  'help.drwDimAligned.summary': 'The true length: of a slanted line, between two points, or from a point square to a slanted line.',
  'help.drwDimAligned.keywords': 'aligned dimension parallel slanted true length point to line',
  'help.drwDimAligned.see': 'drw-dimension',
  'help.drwDimAngle.summary': 'Two lines that are not parallel: the angle between them; parallel lines are refused with the reason. For a small slant whose lines meet far off the view, tick "Write it with a leader" in the dimension panel: the angle is written at the end of a leader from the slant (the same value, kept up to date with the part); automatic dimensioning writes such slants so too.',
  'help.drwDimAngle.keywords': 'angular dimension angle slant leader draft small angle',
  'help.drwDimAngle.see': 'drw-dimension',
  'help.drwDimRadius.summary': 'A circle, an arc or a fillet: its radius R; a whole circle can be given its radius too.',
  'help.drwDimRadius.keywords': 'radius dimension R fillet arc',
  'help.drwDimRadius.see': 'drw-dimension drw-dim-diameter',
  'help.drwDimDiameter.summary': 'A circle, an arc or a cylinder seen from the side: its diameter Ø; a fillet has only its radius.',
  'help.drwDimDiameter.keywords': 'diameter dimension hole cylinder',
  'help.drwDimDiameter.see': 'drw-dimension drw-dim-radius',
  'help.drwDimChamfer.summary': 'Places a chamfer dimension as C-size or distance × angle.',
  'help.drwDimChamfer.keywords': 'drawing chamfer dimension angle C',
  'help.drwDimChamfer.see': 'drw-dimension',
  'help.drwBaseline.summary': 'Creates parallel dimensions from one baseline with stepped spacing.',
  'help.drwBaseline.keywords': 'drawing baseline parallel dimension',
  'help.drwBaseline.see': 'drw-dimension',
  'help.drwOrdinate.summary': 'Pick the origin, the elements to measure, then the paper: their places from one origin.',
  'help.drwOrdinate.keywords': 'ordinate baseline hole positions origin',
  'help.drwArrange.summary': 'Stacks all the linear dimensions outward by length; no value changes.',
  'help.drwArrange.keywords': 'arrange align overlap dimensions',
  'help.drwRepeats.summary': 'Lists the dimensions the drawing gives more than once, for you to tick and delete.',
  'help.drwRepeats.keywords': 'repeated duplicate dimensions check clean up old drawing delete',
  'help.drwNote.summary': 'Adds drawing text with an optional model-attached leader. Select the note to choose a circle or rounded rectangle that fits its text.',
  'help.drwNote.keywords': 'note text leader',
  'help.drwRevision.summary': 'Places a revision triangle marking a changed location, with an optional leader and editable revision code.',
  'help.drwRevision.keywords': 'revision triangle change marker rev',
  'help.drwDatum.summary': 'Puts a datum feature symbol on an edge or a vertex.',
  'help.drwDatum.keywords': 'datum GD&T',
  'help.drwFcf.summary': 'Puts an ISO 1101 feature control frame.',
  'help.drwFcf.keywords': 'geometric tolerance feature control frame GD&T',
  'help.drwCentreMark.summary': 'Puts a centre mark at the centre of a circle or an arc.',
  'help.drwCentreMark.keywords': 'centre mark center',
  'help.drwCentreLine.summary': 'Click two points or drag on the sheet, or switch to Between parallel edges and pick two edges.',
  'help.drwCentreLine.keywords': 'centre line axis symmetry',
  'help.drwSurface.summary': 'Puts a surface finish symbol on a view.',
  'help.drwSurface.keywords': 'surface finish roughness Ra',
  'help.drwHoleTable.summary': 'Lists the holes of the chosen view in a hole table.',
  'help.drwHoleTable.keywords': 'hole table positions',
  'help.drwBom.summary': 'Adds a parts list and balloons to a view of an assembly.',
  'help.drwBom.keywords': 'bom parts list balloons',
  'help.drwPdf.summary': 'Writes the drawing out as a PDF.',
  'help.drwPdf.keywords': 'pdf export print',
  'help.drwDxf.summary': 'Writes the drawing out as a DXF for CAD or a laser cutter.',
  'help.drwDxfCompat.summary': 'Exports compatible DXF with dimensions exploded into lines/text and closed polyline arrowheads for readers such as FreeCAD.',
  'help.drwDwg.summary': 'Exports editable R2018 DWG through LibreDWG in the desktop app, with read-back checks of native dimensions and RGB colors.',
  'help.drwDwg.body': 'Install external LibreDWG 0.14.9228 or newer first. For drawings with several pages, exports the current page.\n\nThe web app edits .3dbd and exports DXF; DWG conversion requires the desktop app.',
  'help.drwDwg.keywords': 'dwg export color editable libredwg',
  'help.drwDwgSetup.summary': 'Downloads and verifies official LibreDWG into the current user’s data folder for DWG import/export in the desktop app.',
  'help.drwImportCad.summary': 'Imports DWG/DXF as an editable detached 2D drawing with lines, text, dimensions and layer colors; save as .3dbd.',
  'help.drwImportCad.body': 'DWG conversion requires the desktop app and external LibreDWG. Supported planar entities can be selected, moved and edited. Dimensions have no 3D model associations.\n\nImports millimetre drawings. Unsupported entities refuse the whole import with reasons; nothing is silently skipped. Circles/arcs become editable polylines with a maximum chord error of 0.001 mm.',
  'help.drwImportCad.keywords': 'dwg dxf import drawing edit layer text dimension color',
  'help.drwDxf.keywords': 'dxf export cad',
  'help.drwSvg.summary': 'Writes the drawing out as an SVG image.',
  'help.drwSvg.keywords': 'svg export image',
  'help.deleteKeepBody.summary': 'Deletes auxiliary or scrap bodies along the timeline, or specifies only finished bodies to keep.',
  'help.deleteKeepBody.keywords': 'delete body keep body multibody auxiliary scrap remove',
};
