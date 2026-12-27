import { SourceError } from '../project/read.ts'
import { convertStrudel, type Conversion } from './community.ts'

export type Result = Conversion | { error: string, start?: number, end?: number } | undefined

self.onmessage = ({ data }: MessageEvent<{ text: string, title: string }>) => {
  let result: Result
  try {
    result = convertStrudel(data.text, data.title)
  } catch (error) {
    // For JavaScript syntax errors keep the native reader's precise marker.
    if (error instanceof SourceError) result = { error: error.message, start: error.start, end: error.end }
    else if (!(error instanceof SyntaxError)) result = { error: error instanceof Error ? error.message : 'Cannot convert this pattern.' }
  }
  self.postMessage(result)
}
