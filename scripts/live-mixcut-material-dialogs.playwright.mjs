/** 素材导入回归走首次代理选择，继续验证各自的素材工作流。 */
export async function skipFirstPreviewProxyPrompt(page) {
  const dialog = page.getByRole('dialog', { name: '预览代理', exact: true });
  await page.addLocatorHandler(dialog, async () => {
    await dialog.getByTestId('preview-proxy-skip').click();
    await dialog.getByText('本批次已跳过批量代理', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '关闭预览代理窗口' }).click();
  }, { times: 1 });
}

export async function closeSavedMaterialDetails(page) {
  const dialog = page.getByRole('dialog', { name: '片段／说明与资料修正' });
  await dialog.getByTestId('material-details-saved').waitFor();
  await dialog.getByRole('button', { name: '关闭片段说明', exact: true }).click();
}
