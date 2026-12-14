/** 将引用的来源空间、PDF 物理页和文件版本写入链接，供资料页核对并定位。 */
export function documentHref(documentId: string, workspaceId?: string, page?: number, version?: string): string {
  const params = new URLSearchParams({ file: documentId });
  if (workspaceId) params.set("workspace", workspaceId);
  if (page) params.set("page", String(page));
  if (version) params.set("version", version);
  return `/documents?${params}`;
}
