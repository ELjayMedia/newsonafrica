/* global wp */
(() => {
  const { createElement: h, useState } = wp.element;
  const { CheckboxControl, TextControl, Button, Notice } = wp.components;

  function Newsroom() {
    const { id, meta, review, dirty, status } = wp.data.useSelect((select) => {
      const editor = select("core/editor");
      return {
        id: editor.getCurrentPostId(),
        meta: editor.getEditedPostAttribute("meta"),
        review: editor.getCurrentPostAttribute("noaReview"),
        dirty: editor.isEditedPostDirty() || editor.isSavingPost(),
        status: editor.getCurrentPostAttribute("status"),
      };
    }, []);
    const [approval, setApproval] = useState(null);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    if (!meta) return null;
    const change = (key) => (value) =>
      wp.data.dispatch("core/editor").editPost({ meta: { ...meta, [key]: value } });
    const record = approval?.version === review?.version ? approval : review?.approved;
    const missingName = meta._noa_sponsored && !meta._noa_sponsor_name?.trim();
    async function approve() {
      setBusy(true);
      setError("");
      try {
        setApproval(
          await wp.apiFetch({
            path: `/noa/v1/posts/${id}/approve`,
            method: "POST",
            data: { version: review.version },
          }),
        );
      } catch (err) {
        setError(err.message || "Approval failed. Reload and try again.");
      } finally {
        setBusy(false);
      }
    }
    return h(
      wp.editor.PluginDocumentSettingPanel,
      { name: "noa-newsroom", title: "Newsroom" },
      h(CheckboxControl, {
        label: "Sponsored",
        checked: !!meta._noa_sponsored,
        onChange: change("_noa_sponsored"),
      }),
      meta._noa_sponsored &&
        h(TextControl, {
          label: "Sponsor name",
          value: meta._noa_sponsor_name || "",
          required: true,
          onChange: change("_noa_sponsor_name"),
        }),
      h(CheckboxControl, {
        label: "AI helped",
        checked: !!meta._noa_ai_helped,
        onChange: change("_noa_ai_helped"),
        help: "Drafting, summarising, translating or captions. An editor must check the work.",
      }),
      missingName && h("p", null, "Enter a sponsor name before approval."),
      record && !dirty
        ? h("p", null, `Approved by ${record.name} · ${record.at}`)
        : status !== "publish" &&
            h(
              "p",
              null,
              "Save the draft and have an editor approve it before publishing or scheduling.",
            ),
      status === "publish" &&
        h(
          "p",
          null,
          "Only a named editor can change live copy. Updating approves the revised article.",
        ),
      review?.canApprove &&
        ["draft", "pending", "private"].includes(status) &&
        h(
          Button,
          {
            variant: "secondary",
            disabled: dirty || busy || missingName || !!record,
            onClick: approve,
            isBusy: busy,
          },
          "Approve saved version",
        ),
      error && h(Notice, { status: "error", isDismissible: false }, error),
    );
  }
  wp.plugins.registerPlugin("noa-newsroom", { render: Newsroom });
})();
