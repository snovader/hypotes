// The source map of a module that `hoist.ts` transforms, chained to the
// inline source map that it came with. A hook that runs after
// `hypotes/register`, through its `nextLoad`, such as one that strips
// TypeScript, can end the module with one. Node reads only a module's last
// source map, so the map of the hoisted code maps through it, to where it
// maps that code.
//
// `@snovader/source-map` splits the incoming map off, decodes it, and numbers
// the chained map's sources and names, and its README says how positions map.
// This chains the map that magic-string decodes through it, into segments
// that magic-string encodes. The package is a development dependency, which
// the bundle includes.
import {
    findSegment,
    indexSourceMap,
    ChainedNames,
    ChainedSources,
    type InputSourceMap,
    type MapIndex
} from '@snovader/source-map';
import type * as MagicStringModule from 'magic-string';

type DecodedSourceMap = MagicStringModule.DecodedSourceMap;
type SourceMapSegment = MagicStringModule.SourceMapSegment;

/** A chained map, decoded, and the `sourceRoot` of its sources, if any */
export interface ChainedSourceMap extends DecodedSourceMap {
    sourceRoot: string | undefined;
}

/**
 * The decoded map of the hoisted code, through the incoming map, to where
 * that one maps it
 */
export function chainSourceMap(
    map: DecodedSourceMap,
    incoming: InputSourceMap
): ChainedSourceMap {
    const index = indexSourceMap(incoming);
    const sources = new ChainedSources(index);
    const names = new ChainedNames(index);
    const mappings = map.mappings.map(line =>
        chainLine(line, map.names, index, sources, names)
    );

    return {
        file: map.file,
        sourceRoot: index.sourceRoot,
        // One may be null, as in the incoming map, which magic-string's
        // types leave out
        sources: sources.sources() as string[],
        sourcesContent: sources.sourcesContent(),
        names: names.names(),
        mappings
    };
}

/**
 * The segments of a line of the map of the hoisted code, through the
 * incoming map. A segment without a source stays as it is. One that the
 * incoming map maps to no source of its own is left out.
 */
function chainLine(
    line: SourceMapSegment[],
    mapNames: string[],
    index: MapIndex,
    sources: ChainedSources,
    names: ChainedNames
): SourceMapSegment[] {
    const chained: SourceMapSegment[] = [];
    for (const segment of line) {
        if (segment.length === 1) {
            chained.push(segment);
            continue;
        }

        const [column, , originalLine, originalColumn, nameIndex] = segment;
        const segments = index.lines[originalLine];
        if (segments == null) {
            continue;
        }

        const found = findSegment(segments, originalColumn);
        if (found === -1) {
            continue;
        }

        const source = sources.indexOf(segments[found + 1]);
        if (source === -1) {
            continue;
        }

        const ownName = nameIndex == null ? undefined : mapNames[nameIndex];
        const name = names.indexOf(segments[found + 4], ownName);
        const incomingLine = segments[found + 2];
        const incomingColumn = segments[found + 3];
        chained.push(
            name === -1
                ? [column, source, incomingLine, incomingColumn]
                : [column, source, incomingLine, incomingColumn, name]
        );
    }

    return chained;
}
