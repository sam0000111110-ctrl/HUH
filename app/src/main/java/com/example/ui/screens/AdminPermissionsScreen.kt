// The copy in this file is Arabic-only on purpose: it is an internal operator screen and every admin
// reads Arabic. Localising it is a strings pass - values/strings.xml plus the nine locale files - and
// it becomes worth doing the day an admin who does not read Arabic exists.
package com.example.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.example.data.remote.AdminPermissionDto
import com.example.data.remote.AdminUserPermissionsDto
import com.example.ui.AyerViewModel
import com.example.ui.loadAdminPermissionCatalog
import com.example.ui.loadAdminPermissions
import com.example.ui.saveAdminPermissions

/**
 * The permission panel: one admin at a time, his resolved set, and a toggle per permission.
 *
 * Three things it says out loud, because the backend already knows them and hiding them would
 * mislead the operator: the super admin's set is implicit, a revocation reaches Firestore on the
 * token's next refresh rather than instantly, and the IBAN permission cannot be restored through
 * this screen once removed - the role route is the way back.
 *
 * Every toggle calls the endpoint. A hidden button is not a permission, so this screen never decides
 * what is allowed: the server refuses and the refusal is rendered beside the toggle that caused it.
 */
@Composable
fun AdminPermissionsScreen(viewModel: AyerViewModel, modifier: Modifier = Modifier) {
    var targetUid by remember { mutableStateOf("") }
    var catalog by remember { mutableStateOf<List<AdminPermissionDto>>(emptyList()) }
    var current by remember { mutableStateOf<AdminUserPermissionsDto?>(null) }
    var refusal by remember { mutableStateOf<Pair<String, String>?>(null) }
    var loadError by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    androidx.compose.runtime.LaunchedEffect(Unit) {
        viewModel.loadAdminPermissionCatalog { result ->
            result.onSuccess { catalog = it.permissions }
        }
    }

    Column(modifier = modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("صلاحيات الإداريين", style = MaterialTheme.typography.titleLarge)
        Text(
            "الخادم يطبّق التغيير مع أول طلب بعد الحفظ. أما firestore.rules فلا تقرأ قائمة الصلاحيات بعد، وما زالت تقرأ الدور فقط.",
            style = MaterialTheme.typography.bodySmall
        )

        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = targetUid,
                onValueChange = { targetUid = it; loadError = null },
                label = { Text("معرف الإداري") },
                singleLine = true,
                modifier = Modifier.weight(1f)
            )
            Button(
                enabled = !busy && targetUid.isNotBlank(),
                onClick = {
                    busy = true
                    loadError = null
                    refusal = null
                    viewModel.loadAdminPermissions(targetUid) { result ->
                        busy = false
                        result.onSuccess { current = it }
                            .onFailure { loadError = it.message ?: "تعذر تحميل الصلاحيات" }
                    }
                }
            ) { Text("تحميل") }
        }

        loadError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }

        val row = current
        if (row == null) {
            Text(
                "لم تُحمَّل صلاحيات أي إداري بعد: أدخل المعرف واضغط تحميل.",
                style = MaterialTheme.typography.bodySmall
            )
            return@Column
        }

        Text("الدور: ${row.adminRole}", style = MaterialTheme.typography.bodyMedium)
        if (row.implicit != null) {
            Text(
                "المشرف الأعلى يملك كل الصلاحيات ضمنيًا ما عدا: ${row.implicit.excludes.joinToString(", ")}",
                style = MaterialTheme.typography.bodySmall
            )
        }
        Text(
            if (row.explicit == null) "القائمة الحالية من الدور، ولم تُمنح فرديًا بعد."
            else "قائمة فردية: ${row.resolved.size} صلاحية.",
            style = MaterialTheme.typography.bodySmall
        )

        // Weighted: a scrollable child of a Column with unbounded height throws at measure time.
        LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            items(catalog) { permission ->
                val granted = row.resolved.contains(permission.name)
                val isRefusal = refusal?.first == permission.name
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(8.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(permission.name, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    permission.group + if (permission.money) " · مال" else "",
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                            Switch(
                                checked = granted,
                                enabled = !busy,
                                onCheckedChange = { want ->
                                    val next = if (want) {
                                        (row.resolved + permission.name).distinct()
                                    } else {
                                        row.resolved.filter { it != permission.name }
                                    }
                                    busy = true
                                    refusal = null
                                    viewModel.saveAdminPermissions(targetUid, next) { result ->
                                        busy = false
                                        result.onSuccess { current = it }
                                            .onFailure { error ->
                                                // Rendered where the toggle sits, not as a toast: the
                                                // operator needs to know which permission was refused
                                                // and why, and the server's own message says it.
                                                refusal = permission.name to (error.message ?: "رُفض التغيير")
                                            }
                                    }
                                }
                            )
                        }
                        if (isRefusal) {
                            Text(
                                refusal?.second ?: "",
                                color = MaterialTheme.colorScheme.error,
                                style = MaterialTheme.typography.bodySmall
                            )
                        }
                    }
                }
            }
        }

        Text(
            "إزالة PAYOUTS_IBAN_REVEAL لا رجعة عنها من التبديل: المشرف الأعلى لا يملكها ضمنيًا فلا يستطيع منحها. الطريق الوحيد هو تغيير الدور، وتغيير الدور إلى دور مختلف يمسح المنح اليدوية؛ ولإعادة صلاحيات الدور كما هي، غيّر الدور ثم أعد الدور السابق.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error
        )
    }
}
