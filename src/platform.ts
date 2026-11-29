export type Event<T> = { payload: T };
declare global {
  interface Window {
    monoxico: {
      invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>;
      listen<T>(event: string, callback: (event: Event<T>) => void): Promise<() => void>;
      emit(event: string, payload?: unknown): void;
      window: {
        close(): Promise<void>; minimize(): Promise<void>; startDragging(): Promise<void>;
        outerPosition(): Promise<{x:number;y:number}>; outerSize(): Promise<{width:number;height:number}>;
      };
      cursorPosition(): Promise<{x:number;y:number}>;
    };
  }
}
export const invoke = <T = unknown>(command: string, args?: Record<string, unknown>) => window.monoxico.invoke<T>(command, args);
export const listen = <T = unknown>(event: string, callback: (event: Event<T>) => void) => window.monoxico.listen(event, callback);
export const emit = (event: string, payload?: unknown) => window.monoxico.emit(event, payload);
export const getCurrentWindow = () => window.monoxico.window;
export const cursorPosition = () => window.monoxico.cursorPosition();
