package com.wyy.dao.impl;

import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.context.annotation.Primary;
import org.springframework.stereotype.Repository;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;

/**
 * PostgreSQL repository for manual track skip records.
 */
@Repository("postgresSkipRecordRepository")
@Primary
@ConditionalOnExpression("T(org.apache.commons.lang3.StringUtils).isNotBlank('${spring.datasource.url:}') && !'dynamodb'.equalsIgnoreCase('${storage.type:}')")
@Slf4j
public class PostgresSkipRecordRepository extends AbstractJdbcSkipRecordRepository {

    @Autowired
    private DataSource dataSource;

    @Override
    protected String getAutoIncrementPkSql() {
        return "id BIGSERIAL PRIMARY KEY";
    }

    @Override
    protected Connection getConnection() throws SQLException {
        if (dataSource == null) {
            throw new SQLException("PostgreSQL DataSource is not initialized");
        }
        return dataSource.getConnection();
    }
}
