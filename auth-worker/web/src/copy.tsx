import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { passwordEnglish } from "../../locales/en";
import { passwordChinese } from "../../locales/zh";
export type Copy = Record<keyof typeof passwordEnglish, string>;
const CopyContext = createContext({
  copy: passwordEnglish as Copy,
  chinese: false,
  toggle: () => {},
});
export function CopyProvider({ children }: { children: ReactNode }) {
  const [chinese, setChinese] = useState(navigator.language.startsWith("zh"));
  useEffect(() => {
    document.documentElement.lang = chinese ? "zh-CN" : "en";
  }, [chinese]);
  return (
    <CopyContext.Provider
      value={{
        copy: chinese ? passwordChinese : passwordEnglish,
        chinese,
        toggle: () => setChinese((value) => !value),
      }}
    >
      {children}
    </CopyContext.Provider>
  );
}
export const useCopy = () => useContext(CopyContext);
