<script lang="ts">
  import { enhance } from "$app/forms";
  import { beforeNavigate, goto } from "$app/navigation";
  import { Copy, LoaderCircle, Plus, X } from "@lucide/svelte";
  import { toast } from "svelte-sonner";
  import SettingsNav from "$lib/components/settings/SettingsNav.svelte";
  import ConfirmDialog from "$lib/components/ui/ConfirmDialog.svelte";
  import { Button } from "$lib/components/ui/button/index.js";
  import { Checkbox } from "$lib/components/ui/checkbox/index.js";
  import { Input } from "$lib/components/ui/input/index.js";
  import { Switch } from "$lib/components/ui/switch/index.js";
  import type { ActionData, PageData } from "./$types.js";

  type Toggle =
    | "internalAuthenticationEnabled"
    | "oidcEnabled"
    | "jitEnabled"
    | "requireVerifiedEmail";
  type Field =
    | "displayName"
    | "authority"
    | "clientId"
    | "groupsClaim"
    | "additionalScopes";

  let { data, form }: { data: PageData; form: ActionData } = $props();
  let draft = $state<PageData["settings"] | null>(null);
  let secret = $state("");
  let saving = $state(false);
  let showResult = $state(true);
  let confirmLeave = $state(false);
  let destination: URL | null = null;
  let discarding = false;

  const saved = $derived({
    ...data.settings,
    recoveryUserIds: data.settings.recoveryUserIds.filter((id) =>
      data.recoveryAccounts.some((account) => account.id === id),
    ),
  });
  const values = $derived(draft ?? saved);
  const dirty = $derived(
    secret !== "" || JSON.stringify(values) !== JSON.stringify(saved),
  );
  const disabled = $derived(data.recoveryMode || saving);
  const needsSecret = $derived(
    !data.hasSecret ||
      values.authority.trim() !== saved.authority ||
      values.clientId.trim() !== saved.clientId,
  );
  const needsScope = $derived(
    !!values.groupsClaim.trim() &&
      values.groupsClaim.trim() !== "groups" &&
      !values.additionalScopes.trim(),
  );
  const mapsProtectedGroup = $derived(
    values.groupMappings.some((mapping) =>
      data.groups.some(
        (group) => !group.defaultAllowed && group.id === mapping.groupId,
      ),
    ),
  );

  function resetDraft() {
    draft = {
      ...saved,
      groupMappings: saved.groupMappings.map((mapping) => ({ ...mapping })),
      recoveryUserIds: [...saved.recoveryUserIds],
    };
    secret = "";
  }

  $effect.pre(resetDraft);

  beforeNavigate((navigation) => {
    if (!dirty || discarding) return;
    navigation.cancel();
    if (navigation.willUnload) return;
    destination = navigation.to?.url ?? null;
    confirmLeave = true;
  });

  async function discardChanges() {
    const target = destination;
    if (!target) return;
    destination = null;
    discarding = true;
    try {
      // SvelteKit already resolved this destination in beforeNavigate.
      // eslint-disable-next-line svelte/no-navigation-without-resolve
      await goto(target);
    } finally {
      discarding = false;
    }
  }

  async function copyAddress(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied.`);
    } catch {
      toast.error("Copy failed.");
    }
  }
</script>

<svelte:head><title>Authentication settings - Akaun</title></svelte:head>

{#snippet toggle(name: Toggle, label: string, help: string)}
  <div class="set-row auth-toggle">
    <div>
      <label class="set-row-label" for={name}>{label}</label>
      <p class="auth-hint" id={name + "-help"}>{help}</p>
    </div>
    <Switch
      id={name}
      {name}
      {disabled}
      aria-describedby={name + "-help"}
      bind:checked={values[name]}
    />
  </div>
{/snippet}

{#snippet field(name: Field, label: string, help = "", maxlength?: number)}
  <div class="set-row auth-field">
    <div>
      <label class="set-row-label" for={name}>{label}</label>
      {#if help}<p class="auth-hint" id={name + "-help"}>{help}</p>{/if}
    </div>
    <Input
      id={name}
      {name}
      {maxlength}
      autocomplete="off"
      required={name === "authority" ||
        name === "clientId" ||
        name === "groupsClaim"}
      type={name === "authority" ? "url" : "text"}
      placeholder={name === "displayName" ? "SSO" : undefined}
      aria-describedby={help ? name + "-help" : undefined}
      bind:value={values[name]}
    />
  </div>
{/snippet}

{#snippet address(label: string, value: string, help = "")}
  {#if value}
    <div class="set-row auth-field">
      <div>
        <div class="set-row-label">{label}</div>
        {#if help}<p class="auth-hint">{help}</p>{/if}
      </div>
      <div class="auth-address">
        <code>{value}</code>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Copy ${label.toLowerCase()}`}
          onclick={() => copyAddress(label, value)}><Copy /></Button
        >
      </div>
    </div>
  {/if}
{/snippet}

<div class="screen">
  <header class="topbar">
    <div class="topbar-left">
      <h1 class="page-title">Settings</h1>
      <p class="page-sub">Configure your workspace</p>
    </div>
  </header>

  <div class="set-layout">
    <SettingsNav
      active="authentication"
      canManageUsers
      canSeeSettings={data.canSeeSettings}
      canReadTax={data.canReadTax}
      canSeeBooks={data.canSeeBooks}
      canManageSettings={data.canManageSettings}
    />
    <div class="set-content auth-content">
      <section class="set-section">
        <div class="set-section-head">
          <h2 class="set-section-title">Authentication</h2>
          <p class="set-section-sub">
            Provider sign-in and account provisioning.
          </p>
        </div>

        <form
          method="POST"
          use:enhance={() => {
            saving = true;
            showResult = true;
            return async ({ result, update }) => {
              discarding =
                result.type === "success" || result.type === "redirect";
              try {
                await update({ reset: false });
              } finally {
                discarding = false;
                saving = false;
              }
            };
          }}
        >
          <input type="hidden" name="revision" value={data.revision} />
          {#each values.recoveryUserIds as id (id)}
            <input type="hidden" name="recoveryUserId" value={id} />
          {/each}
          {#if data.recoveryMode}
            <p class="auth-notice" role="status">
              Recovery mode is on. Turn it off to change authentication
              settings.
            </p>
          {/if}
          {#if values.oidcEnabled && !data.callback}
            <p class="auth-notice" role="status">
              Configure the public URL in <code>PUBLIC_BASE_URL</code> or
              <code>ORIGIN</code> to enable OIDC.
            </p>
          {/if}

          <fieldset class="auth-form" {disabled}>
            <h3 class="set-subsection-label">Sign-in methods</h3>
            <div class="set-rows">
              {@render toggle(
                "internalAuthenticationEnabled",
                "Internal authentication",
                "Allow local accounts to sign in with a username and password.",
              )}
              {@render toggle(
                "oidcEnabled",
                "OIDC authentication",
                "Use an identity provider for sign-in and account provisioning.",
              )}
            </div>

            {#if saved.oidcEnabled && !values.oidcEnabled}
              <p class="auth-notice" role="status">
                Saving ends OIDC sessions and turns off account provisioning.
                Akaun keeps the saved provider credentials.
              </p>
            {/if}

            {#if values.oidcEnabled}
              <h3 class="set-subsection-label">OpenID Connect</h3>
              <div class="set-rows">
                {@render field(
                  "displayName",
                  "Provider name",
                  "Shown on the sign-in button. Leave blank to use SSO.",
                  80,
                )}
                {@render field(
                  "authority",
                  "Issuer URL",
                  "Copy the provider’s issuer URL exactly, including any trailing slash.",
                  2048,
                )}
                {@render field("clientId", "Client ID", "", 256)}
                <div class="set-row auth-field">
                  <div>
                    <label class="set-row-label" for="clientSecret"
                      >Client credential</label
                    >
                    <p class="auth-hint" id="clientSecret-help">
                      {needsSecret
                        ? "Enter the client secret from your provider."
                        : "Leave blank to keep the saved client secret."}
                    </p>
                  </div>
                  <Input
                    id="clientSecret"
                    name="clientSecret"
                    type="password"
                    autocomplete="new-password"
                    placeholder={needsSecret ? undefined : "••••••••••••"}
                    maxlength={4096}
                    aria-describedby="clientSecret-help"
                    required={needsSecret}
                    bind:value={secret}
                  />
                </div>
              </div>

              {#if data.callback || data.logout}
                <div class="set-rows auth-extra">
                  {@render address("Redirect URI", data.callback)}
                  {@render address(
                    "Back-channel logout URI",
                    data.logout,
                    "Optional. Add this URL to your provider to end Akaun sessions on provider sign-out.",
                  )}
                </div>
              {/if}

              <h3 class="set-subsection-label">Account provisioning</h3>
              <div class="set-rows">
                {@render toggle(
                  "jitEnabled",
                  "Create accounts on first sign-in (JIT)",
                  "Create passwordless accounts for users the provider allows.",
                )}
                {#if values.jitEnabled}
                  {@render toggle(
                    "requireVerifiedEmail",
                    "Require verified email",
                    "Create accounts only when the provider verifies the email address.",
                  )}
                {/if}
              </div>

              {#if values.jitEnabled}
                <div class="set-rows auth-extra">
                  <div class="set-row auth-field">
                    <div>
                      <label class="set-row-label" for="defaultGroupId"
                        >Default group</label
                      >
                      <p class="auth-hint" id="defaultGroup-help">
                        Used for new accounts without a matching group mapping.
                      </p>
                    </div>
                    <select
                      id="defaultGroupId"
                      name="defaultGroupId"
                      required
                      aria-describedby="defaultGroup-help"
                      value={values.defaultGroupId ?? ""}
                      onchange={(event) =>
                        (values.defaultGroupId =
                          Number(event.currentTarget.value) || null)}
                    >
                      <option value="" disabled>Select a group</option>
                      {#each data.groups.filter((group) => group.defaultAllowed) as group (group.id)}
                        <option value={group.id}>{group.name}</option>
                      {/each}
                    </select>
                  </div>
                  {@render field(
                    "groupsClaim",
                    "Groups claim",
                    "The ID token claim that lists groups or roles, such as groups or entitlements.",
                    256,
                  )}
                  {@render field(
                    "additionalScopes",
                    "Additional scopes",
                    "Separate scope names with spaces. Akaun always requests openid, profile and email." +
                      (needsScope
                        ? ` Add the scope your provider uses to return the ${values.groupsClaim.trim()} claim.`
                        : ""),
                    1300,
                  )}
                </div>

                <h3 class="set-subsection-label">Group mapping</h3>
                <p class="auth-hint">
                  Akaun applies these mappings at sign-in to accounts created
                  through JIT. Manually linked accounts use the groups assigned
                  under Users &amp; Groups. When you remove a mapping, Akaun
                  removes the group it granted at the next sign-in.
                </p>
                <div class="auth-mappings">
                  {#each values.groupMappings as mapping, index (mapping)}
                    <div class="auth-mapping">
                      <Input
                        name="externalGroup"
                        aria-label={`Claim value ${index + 1}`}
                        placeholder="Claim value"
                        autocomplete="off"
                        required
                        maxlength={256}
                        bind:value={mapping.externalGroup}
                      />
                      <select
                        name="groupId"
                        aria-label={`Akaun group ${index + 1}`}
                        required
                        value={mapping.groupId || ""}
                        onchange={(event) =>
                          (mapping.groupId = Number(event.currentTarget.value))}
                      >
                        <option value="" disabled>Select a group</option>
                        {#each data.groups as group (group.id)}
                          <option value={group.id}>{group.name}</option>
                        {/each}
                      </select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove mapping ${index + 1}`}
                        onclick={() => values.groupMappings.splice(index, 1)}
                        ><X /></Button
                      >
                    </div>
                  {/each}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    class="justify-self-start"
                    disabled={disabled || values.groupMappings.length >= 50}
                    onclick={() =>
                      values.groupMappings.push({
                        externalGroup: "",
                        groupId: 0,
                      })}><Plus /> Add mapping</Button
                  >
                </div>
                {#if mapsProtectedGroup}
                  <p class="auth-notice" role="status">
                    Mapping a protected group grants its full access, including
                    settings, to everyone in the matching provider group.
                  </p>
                {/if}
              {/if}
            {/if}

            {#if !values.internalAuthenticationEnabled}
              <h3 class="set-subsection-label">Local administrators</h3>
              <p class="auth-hint">
                Select administrators who can use a password through Local
                sign-in. If you’re signed in with a password, select your own
                account before saving.
              </p>
              {#if data.recoveryAccounts.length}
                <div class="set-rows auth-extra">
                  {#each data.recoveryAccounts as account (account.id)}
                    <div class="set-row auth-toggle">
                      <label
                        class="set-row-label"
                        for={`recovery-${account.id}`}>{account.username}</label
                      >
                      <Checkbox
                        id={`recovery-${account.id}`}
                        {disabled}
                        checked={values.recoveryUserIds.includes(account.id)}
                        onCheckedChange={(checked) => {
                          values.recoveryUserIds = checked
                            ? [...values.recoveryUserIds, account.id]
                            : values.recoveryUserIds.filter(
                                (id) => id !== account.id,
                              );
                        }}
                      />
                    </div>
                  {/each}
                </div>
              {/if}
            {/if}

            <p class="auth-hint auth-save-hint">
              Changes apply when you save. Hidden settings keep their saved
              values.
              {#if values.oidcEnabled}Changing the provider or client credential
                ends existing SSO sessions.{/if}
            </p>
            {#if showResult && form?.error}
              <p class="auth-notice auth-error" role="alert">{form.error}</p>
            {:else if showResult && form?.saved}
              <p class="auth-notice" role="status">
                Authentication settings saved.
              </p>
            {/if}
            <div class="auth-actions">
              <Button type="submit" disabled={disabled || !dirty}>
                {#if saving}<LoaderCircle class="animate-spin" /> Saving…{:else}Save{/if}
              </Button>
              <Button
                type="button"
                variant="outline"
                {disabled}
                onclick={() => {
                  resetDraft();
                  showResult = false;
                }}>Reset changes</Button
              >
            </div>
          </fieldset>
        </form>
      </section>
    </div>
  </div>
</div>

<ConfirmDialog
  bind:open={confirmLeave}
  title="Unsaved changes"
  description="You have unsaved changes on this page. Leave and discard them?"
  confirmLabel="Discard changes"
  cancelLabel="Keep editing"
  onConfirm={discardChanges}
/>

<style>
  .auth-content,
  .auth-field > div {
    min-width: 0;
  }
  .auth-form {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
  .auth-toggle {
    flex-direction: row;
    align-items: center;
  }
  .auth-field {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .auth-extra {
    margin-top: 10px;
  }
  .auth-address {
    display: flex;
    align-items: flex-start;
    gap: 6px;
  }
  .auth-address code {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    font-size: 12px;
  }
  .auth-hint {
    margin: 3px 0 0;
    color: var(--muted-foreground);
    font-size: 12px;
  }
  .auth-notice {
    padding: 10px 12px;
    margin: 10px 0;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--card);
    font-size: 13px;
    overflow-wrap: anywhere;
  }
  .auth-error {
    border-color: var(--destructive);
    color: var(--destructive);
  }
  .auth-mappings {
    display: grid;
    gap: 8px;
    margin-top: 10px;
  }
  .auth-mapping {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
  }
  select {
    width: 100%;
    min-width: 0;
    height: 36px;
    padding: 0 8px;
    border: 1px solid var(--input);
    border-radius: var(--radius);
    background: var(--background);
    color: var(--foreground);
    font: inherit;
    font-size: 13px;
  }
  select:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }
  .auth-save-hint {
    margin-top: 18px;
  }
  .auth-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 14px;
  }
  @media (max-width: 767px) {
    .auth-field {
      grid-template-columns: minmax(0, 1fr);
    }
    .auth-mapping {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .auth-mapping select {
      grid-column: 1;
    }
    .auth-mapping :global(button) {
      grid-column: 2;
      grid-row: 1 / span 2;
    }
  }
</style>
