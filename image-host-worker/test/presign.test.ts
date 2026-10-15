// SigV4 预签名黄金向量测试。
//
// 向量由 botocore（AWS 官方签名实现，也是 R2 文档推荐的 presign 工具链）固定时间戳生成，
// 与 AWS "Authenticating Requests: Using Query Parameters (SigV4)" 文档示例输入一致。
// 重新生成向量：
//   python3 -m venv /tmp/sigv4-oracle && /tmp/sigv4-oracle/bin/pip install botocore
//   S3SigV4QueryAuth(credentials, "s3", region, expires=秒, mock 当前时间为 X-Amz-Date)

import { describe, expect, it } from "vitest";
import { presign } from "../src/presign";

const CREDENTIALS = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};

describe("presign", () => {
  it("复现 AWS SigV4 文档示例（GET /test.txt，us-east-1，86400s）", async () => {
    const { url } = await presign({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      ...CREDENTIALS,
      region: "us-east-1",
      expiresInSeconds: 86400,
      now: new Date("2015-08-30T12:36:00Z"),
    });
    expect(url).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt" +
        "?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
        "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20150830%2Fus-east-1%2Fs3%2Faws4_request" +
        "&X-Amz-Date=20150830T123600Z" +
        "&X-Amz-Expires=86400" +
        "&X-Amz-SignedHeaders=host" +
        "&X-Amz-Signature=521637ae755c6b7bc3e002704050eddc3846d6ef73a321ea51675bdf77c2cc04",
    );
  });

  it("R2 path-style GET（region auto，默认 TTL）", async () => {
    const { url, expiresAt } = await presign({
      method: "GET",
      host: "b3838716ec9751a9294f72ae81d4eba3.r2.cloudflarestorage.com",
      path: "/image-bed/i/2026/10/13/0011223344556677.png",
      ...CREDENTIALS,
      region: "auto",
      expiresInSeconds: 300,
      now: new Date("2026-10-13T12:00:00Z"),
    });
    expect(url).toBe(
      "https://b3838716ec9751a9294f72ae81d4eba3.r2.cloudflarestorage.com/image-bed/i/2026/10/13/0011223344556677.png" +
        "?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
        "&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261013%2Fauto%2Fs3%2Faws4_request" +
        "&X-Amz-Date=20261013T120000Z" +
        "&X-Amz-Expires=300" +
        "&X-Amz-SignedHeaders=host" +
        "&X-Amz-Signature=542de2c719c27e21d7ddc13922fd3f755cb4f477bcac99d2dac9e20c3ce5536f",
    );
    expect(expiresAt.toISOString()).toBe("2026-10-13T12:05:00.000Z");
  });

  it("R2 path-style PUT 生成独立签名", async () => {
    const { url } = await presign({
      method: "PUT",
      host: "b3838716ec9751a9294f72ae81d4eba3.r2.cloudflarestorage.com",
      path: "/image-bed/i/2026/10/13/0011223344556677.png",
      ...CREDENTIALS,
      region: "auto",
      expiresInSeconds: 300,
      now: new Date("2026-10-13T12:00:00Z"),
    });
    expect(url).toContain(
      "&X-Amz-Signature=b4895a476cd4b9534a3dd12e55240dc6271886a45fe62233b6d55aa677923a8f",
    );
  });

  it("路径中的保留字符按 RFC3986 编码（空格、非 ASCII）", async () => {
    const { url } = await presign({
      method: "GET",
      host: "acct.r2.cloudflarestorage.com",
      path: "/bucket/a b/图片.png",
      ...CREDENTIALS,
      region: "auto",
      expiresInSeconds: 60,
      now: new Date("2026-10-13T12:00:00Z"),
    });
    expect(url).toContain("/bucket/a%20b/%E5%9B%BE%E7%89%87.png?");
  });
});
