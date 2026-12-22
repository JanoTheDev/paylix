<script setup lang="ts">
async function buy() {
  const { checkoutUrl } = await $fetch("/api/checkout", { method: "POST" });
  await navigateTo(checkoutUrl, { external: true });
}
</script>

<template>
  <button @click="buy">Buy</button>
</template>
