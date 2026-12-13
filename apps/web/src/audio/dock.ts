import { createContext } from "react";

/** The slot under the reader header where the audio player docks. */
export const ReaderDockContext = createContext<HTMLElement | null>(null);
