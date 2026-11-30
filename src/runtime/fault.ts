/** 显式测试故障点；正常环境不能启用。 */
export function fault(point: string) {
  if (process.env.NODE_ENV === "test" && process.env.MATH_MACHINE_TEST_FAULT === point) process.kill(process.pid, "SIGKILL");
}
