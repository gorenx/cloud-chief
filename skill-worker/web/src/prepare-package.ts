import { policy, type Manifest } from "../../src/contracts/skills";
export type PreparedPackage = {
  blob: Blob;
  files: Manifest["files"];
  skills: Manifest["skills"];
  artifact: Manifest["artifact"];
};
const preparationTimeout = 30000;
export function preparePackage(file: File): Promise<PreparedPackage> {
  if (file.size > policy.artifactBytes)
    return Promise.reject(Error("Choose a ZIP package no larger than 32 MiB."));
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./package-worker.ts", import.meta.url), {
      type: "module",
    });
    const done = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    const timer = setTimeout(() => {
      done();
      reject(
        Error("Package preparation timed out. Reduce the archive and retry."),
      );
    }, preparationTimeout);
    worker.onmessage = (event) => {
      done();
      if (event.data.ok) resolve(event.data);
      else reject(Error(event.data.message));
    };
    worker.onerror = () => {
      done();
      reject(Error("Package preparation failed. Check the ZIP and retry."));
    };
    file
      .arrayBuffer()
      .then((bytes) => worker.postMessage({ bytes }, [bytes]))
      .catch((error) => {
        done();
        reject(error);
      });
  });
}
